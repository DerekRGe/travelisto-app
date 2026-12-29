/** The portal's calls to the Worker. Same origin, the session cookie, JSON. A 401 means the session ended: the page is reloaded and shows sign-in. */
import type { AdminAccount, AdminLook, AdminPeople, AdminUsage, AdminTrip, AdminTripDetail, AdminTripSwitch, GalleryLook, PortalRole, NewTripSetup, PortalGrant, PortalInvitation, PortalTrips } from "@/shared/portal";
import type { CatalogPhoto, CatalogPhotoInput, CatalogPlace, CatalogPlaceInput } from "@/shared/catalogue";
import type { FeedbackAnswer, FeedbackBody } from "@/shared/feedback";
import type { Theme } from "@/shared/theme";
import type { AddressCheck, CreatedTrip, TripSetupInput } from "@/shared/trip-setup";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code?: string,
    message?: string,
    /** The fields a refused form names: `{ "people.0.email": "email" }`. */
    readonly fields?: Record<string, string>,
  ) {
    super(message ?? `HTTP ${status}`);
  }
}

/** The portal's pages that need no sign-in (worker/portal.ts PORTAL_PUBLIC_PAGES). */
const PUBLIC_PATHS = ["/help"];

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      credentials: "same-origin",
      headers: body === undefined ? { accept: "application/json" } : { accept: "application/json", "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new ApiError(0, "network");
  }
  const json = (await res.json().catch(() => ({}))) as T & { error?: string; code?: string; fields?: Record<string, string> };
  if (res.status === 401) {
    // The help page is open to everyone (roadmap U.6): there a 401 only means nobody is signed in, and the page stays.
    if (!PUBLIC_PATHS.includes(location.pathname.replace(/\/+$/, ""))) location.assign("/");
    throw new ApiError(401);
  }
  if (!res.ok) throw new ApiError(res.status, json.code, json.error, json.fields);
  return json;
}

/** A place in the catalogue's search: its facts, and its first photo that may be shown. */
export type CatalogueHit = CatalogPlace & { photo: { file: string; credit?: string } | null };

export const portalApi = {
  trips: () => call<PortalTrips>("GET", "/api/portal/trips"),
  invitations: () => call<{ invitations: PortalInvitation[] }>("GET", "/api/portal/invitations").then((r) => r.invitations),
  accept: (id: string) => call<{ ok: true; url: string | null }>("POST", `/api/portal/invitations/${encodeURIComponent(id)}/accept`, {}),
  newTrip: () => call<NewTripSetup>("GET", "/api/portal/new-trip"),
  addressCheck: (label: string) => call<AddressCheck>("GET", `/api/portal/trips/address/${encodeURIComponent(label)}`),
  createTrip: (body: TripSetupInput) => call<CreatedTrip>("POST", "/api/portal/trips", body),
  saveLook: (name: string, theme: Theme) => call<GalleryLook>("POST", "/api/portal/themes", { name, theme }),
  adminLooks: () => call<{ looks: AdminLook[] }>("GET", "/api/admin/themes").then((r) => r.looks),
  removeLook: (id: string) => call<{ ok: true }>("DELETE", `/api/admin/themes/${encodeURIComponent(id)}`),
  /** One file for a trip just made (roadmap 5.6): the raw body, its type, its name in the query. */
  addFile: async (tripId: string, file: File): Promise<void> => {
    let res: Response;
    try {
      res = await fetch(`/api/portal/trips/${encodeURIComponent(tripId)}/resources?filename=${encodeURIComponent(file.name)}`, {
        method: "POST",
        credentials: "same-origin",
        headers: { accept: "application/json", "content-type": file.type },
        body: file,
        signal: AbortSignal.timeout(60_000),
      });
    } catch {
      throw new ApiError(0, "network");
    }
    if (!res.ok) throw new ApiError(res.status, ((await res.json().catch(() => ({}))) as { code?: string }).code);
  },
  retryAddress: (tripId: string) => call<CreatedTrip>("POST", `/api/portal/trips/${encodeURIComponent(tripId)}/address`, {}),
  /** The language, kept on the account (worker/account-routes.ts `PUT /portal/prefs`). */
  saveLang: (lang: "en" | "es-MX") => call<{ lang: string }>("PUT", "/api/portal/prefs", { lang }),
  /** Feedback about the app (roadmap U.7). */
  sendFeedback: (body: FeedbackBody) => call<FeedbackAnswer>("POST", "/api/feedback", body),
  signOut: () => call("POST", "/api/auth/sign-out", {}),
  accounts: () => call<{ accounts: AdminAccount[] }>("GET", "/api/admin/accounts").then((r) => r.accounts),
  adminTrips: () => call<{ trips: AdminTrip[] }>("GET", "/api/admin/trips").then((r) => r.trips),
  /** One trip's admin page (roadmap U.5a): its settings, address, look and members; and the changes an admin makes to them. */
  adminTrip: (tripId: string) => call<AdminTripDetail>("GET", `/api/admin/trips/${encodeURIComponent(tripId)}`),
  saveTripSettings: (tripId: string, change: Record<string, unknown>) => call<AdminTripDetail>("PATCH", `/api/admin/trips/${encodeURIComponent(tripId)}/settings`, change),
  /** Whether the trip's own currency may still change (Q.3): fixed once the trip holds money. */
  tripCurrencyLock: (tripId: string) => call<{ locked: boolean; held: string[] }>("GET", `/api/admin/trips/${encodeURIComponent(tripId)}/currency-lock`),
  setTripLook: (tripId: string, themeId: string) => call<AdminTripDetail>("PUT", `/api/admin/trips/${encodeURIComponent(tripId)}/theme`, { themeId }),
  /** A feature switch on for this trip before its release, or back off (roadmap O.11). Answers with the trip's whole list. */
  setTripSwitch: (tripId: string, name: string, on: boolean) => call<{ switches: AdminTripSwitch[] }>("PUT", `/api/admin/trips/${encodeURIComponent(tripId)}/switches/${encodeURIComponent(name)}`, { on }).then((r) => r.switches),
  /** The People page (roadmap U.5b). */
  people: () => call<AdminPeople>("GET", "/api/admin/people"),
  setMemberRole: (tripId: string, userId: string, role: PortalRole) => call<{ ok: true }>("PATCH", `/api/admin/trips/${encodeURIComponent(tripId)}/members/${encodeURIComponent(userId)}`, { role }),
  removeMember: (tripId: string, userId: string) => call<{ ok: true }>("DELETE", `/api/admin/trips/${encodeURIComponent(tripId)}/members/${encodeURIComponent(userId)}`),
  inviteToTrip: (tripId: string, body: { email: string; name: string; role: PortalRole; lang: "en" | "es-MX" }) => call<{ id: string }>("POST", `/api/admin/trips/${encodeURIComponent(tripId)}/invitations`, body),
  turnOff: (userId: string) => call<{ ok: true }>("POST", `/api/admin/accounts/${encodeURIComponent(userId)}/off`, {}),
  turnOn: (userId: string) => call<{ ok: true }>("POST", `/api/admin/accounts/${encodeURIComponent(userId)}/on`, {}),
  /** The usage dashboard (roadmap U.5d). */
  usage: () => call<AdminUsage>("GET", "/api/admin/usage"),
  /** A trip's life (roadmap U.5c). */
  archiveTrip: (tripId: string) => call<AdminTripDetail>("POST", `/api/admin/trips/${encodeURIComponent(tripId)}/archive`, {}),
  restoreTrip: (tripId: string) => call<AdminTripDetail>("POST", `/api/admin/trips/${encodeURIComponent(tripId)}/restore`, {}),
  setArchiveAfter: (tripId: string, days: number | null) => call<AdminTripDetail>("PUT", `/api/admin/trips/${encodeURIComponent(tripId)}/archive-after`, { days }),
  deleteTrip: (tripId: string, name: string) => call<{ stage: string; export_expires_at: string | null }>("POST", `/api/admin/trips/${encodeURIComponent(tripId)}/delete`, { confirm_name: name }),
  checkAddress: (tripId: string) => call<CreatedTrip>("POST", `/api/admin/trips/${encodeURIComponent(tripId)}/address/check`, {}),
  markAttached: (tripId: string) => call<CreatedTrip>("POST", `/api/admin/trips/${encodeURIComponent(tripId)}/address/attached`, { confirm: true }),
  /** The shared catalogue (roadmap 3.16): a platform admin's calls under /api/admin/catalogue. */
  catalogueSearch: (q: string, kind: string) => {
    const p = new URLSearchParams({ limit: "50" });
    if (q.trim()) p.set("q", q.trim());
    if (kind) p.set("kind", kind);
    return call<{ places: CatalogueHit[] }>("GET", `/api/admin/catalogue/places?${p}`).then((r) => r.places);
  },
  cataloguePlace: (id: string) => call<{ place: CatalogPlace; photos: CatalogPhoto[] }>("GET", `/api/admin/catalogue/places/${encodeURIComponent(id)}`),
  catalogueSave: (id: string, input: CatalogPlaceInput) => call<{ place: CatalogPlace }>("PUT", `/api/admin/catalogue/places/${encodeURIComponent(id)}`, input).then((r) => r.place),
  catalogueDelete: (id: string) => call<{ ok: true }>("DELETE", `/api/admin/catalogue/places/${encodeURIComponent(id)}`),
  /** Correct a photo's credit and permission record (the operator only). */
  catalogueSavePhoto: (file: string, input: CatalogPhotoInput) => call<{ photo: CatalogPhoto }>("PUT", `/api/admin/catalogue/photos/${encodeURIComponent(file)}`, input).then((r) => r.photo),
  catalogueDetach: (id: string, file: string) => call<{ ok: true }>("DELETE", `/api/admin/catalogue/places/${encodeURIComponent(id)}/photos/${encodeURIComponent(file)}`),
  grant: (userId: string, grant: PortalGrant["grant"], maxTrips: number | null) => call<{ grants: PortalGrant[] }>("PUT", `/api/admin/accounts/${encodeURIComponent(userId)}/grants`, { grant, max_trips: maxTrips }),
  revoke: (userId: string, grant: PortalGrant["grant"]) => call<{ grants: PortalGrant[] }>("DELETE", `/api/admin/accounts/${encodeURIComponent(userId)}/grants?grant=${encodeURIComponent(grant)}`),
};
