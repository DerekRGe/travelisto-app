/**
 * What the portal's routes send and the portal page reads (worker/portal.ts, src/portal/). Types only: the Worker builds these
 * from the shared database, so a person is only ever sent the trips they belong to or are invited to.
 */

import type { HeroId, Theme } from "./theme";
import type { OwnMarkNode } from "./theme-art";
import type { IconSource } from "./trip-icon";

export type PortalRole ="owner" | "traveler" | "follower";

/** One mode's colours for a trip's card: the tile and the mark on it, the page colour, and the text on it. All hex, from the trip's checked theme. */
export interface PortalLookMode {
  tile: string;
  glyph: string;
  paper: string;
  ink: string;
  accent: string;
}

/** The small summary of a trip's own look that its card draws: never the whole theme. */
export interface PortalLook {
  seal?: string;
  hero: HeroId;
  /** The look's own mark (roadmap 5.17), when `hero` is `own`: checked shapes only (src/shared/theme-art.ts). */
  mark?: OwnMarkNode[];
  light: PortalLookMode;
  dark: PortalLookMode;
}

export interface PortalTripCard {
  id: string;
  hostname: string;
  name: string;
  shortName: string;
  role: PortalRole;
  /** "pending_address": the trip exists and is the owner's, but its address is not attached yet (it is opened once it is). */
  status: "live" | "pending_address";
  /** Where the trip is opened. */
  url: string;
  dates: { start: string; end: string } | null;
  look: PortalLook;
}

export interface PortalGrant {
  grant: "trips.create" | "platform.admin";
  max_trips: number | null;
}

/** GET /api/portal/trips */
export interface PortalTrips {
  email: string;
  trips: PortalTripCard[];
  grants: PortalGrant[];
}

/** GET /api/portal/invitations: pending invitations to the signed-in account's own address. */
export interface PortalInvitation {
  id: string;
  trip_name: string;
  role: PortalRole;
  invited_by: string | null;
  expires_at: string;
}

/** GET /api/admin/accounts */
export interface AdminAccount {
  id: string;
  email: string;
  name: string;
  trips: number;
  grants: PortalGrant[];
}

/** GET /api/admin/trips: the operator's read-only list. */
export interface AdminTrip {
  id: string;
  hostname: string;
  name: string;
  members: number;
  last_backup_at: string | null;
  /** "pending_address": waiting for the hostname to be attached by hand (docs/hosting/trip-addresses.md). */
  status: "live" | "pending_address";
  /** When the trip was made: a pending trip's age. */
  created_at: string;
  /** Why a pending trip's address is not live yet: a code ("attaching", "not_configured", "unavailable"), never text from a remote service. */
  address_note: string | null;
}

/** One account on the admin's People page (roadmap U.5b): its grants, whether it is turned off, and each trip it is on with its role. */
export interface AdminPerson {
  id: string;
  email: string;
  name: string;
  off: boolean;
  grants: PortalGrant[];
  trips: { trip_id: string; trip_name: string; role: PortalRole }[];
}

/** GET /api/admin/people: every account, and every trip (to invite to). */
export interface AdminPeople {
  accounts: AdminPerson[];
  trips: { id: string; name: string }[];
}

/** The free plan's limits the usage dashboard shows numbers beside (architecture §11). */
export const FREE_PLAN = {
  /** Workers requests a day, for the whole service. */
  requests_per_day: 100_000,
  /** Durable Object (trip database) storage, all trips together. */
  database_bytes_total: 5_000_000_000,
  /** One trip database. */
  database_bytes_each: 1_000_000_000,
  /** R2 storage (every trip's files). */
  file_bytes: 10_000_000_000,
} as const;

/** GET /api/admin/usage (roadmap U.5d): per trip and in total; the last 30 days, oldest first. Never about a person. */
export interface AdminUsage {
  days: string[];
  limits: typeof FREE_PLAN;
  trips: {
    id: string;
    name: string;
    life: "active" | "archived";
    storage: { db_bytes: number; file_bytes: number; file_count: number; partial: boolean; counted_on: string } | null;
    /** Requests a day, one per `days`. */
    requests: number[];
    /** The routine's runs for the trip, and their minutes: in all, and by the day a run started (one per `days`). */
    runs: { count: number; minutes: number; by_day: number[] };
  }[];
  total: { db_bytes: number; file_bytes: number; requests: number[]; runs: { count: number; minutes: number; by_day: number[] } };
}

/** GET /api/admin/trips/:id (roadmap U.5a): one trip as its admin page shows it. Settings, address, look and members; never the trip's content. */
export interface AdminTripDetail {
  id: string;
  hostname: string;
  /** Where the trip is opened (its members only: a platform admin who is not a member is refused there). */
  url: string;
  status: "live" | "pending_address";
  address_note: string | null;
  settings: {
    name: string;
    shortName: string;
    dates: { start: string; end: string };
    timeZone: string;
    currency: { code: string; symbol: string };
    languages: ("en" | "es-MX")[];
  };
  look: PortalLook;
  /** The gallery look the trip's look was taken from, when it was. */
  theme_id: string | null;
  members: { user_id: string; name: string; role: PortalRole }[];
  /** The last changes an admin made to it: when, what kind, and the names of the settings. */
  changes: { at: string; action: string; fields: string[] }[];
  /** Its life after it ends (roadmap U.5c): archived is read-only. */
  life: "active" | "archived";
  archived_at: string | null;
  /** Days after its last date it becomes archived; null: the platform's default (`archive_default_days`). */
  archive_after_days: number | null;
  archive_default_days: number;
  /** The day an active trip becomes archived. */
  archive_due: string | null;
  /** A delete that was started and has not finished (it carries on by itself). */
  deletion: { stage: string; last_error: string | null; export_expires_at: string | null } | null;
  /** Every declared feature switch and its state on this trip (roadmap O.11); missing from older workers. */
  switches?: AdminTripSwitch[];
}

/**
 * A feature switch as a trip's admin page shows it (roadmap O.11, src/shared/switches.ts): what it turns on, the release it ships in,
 * whether that release is out (`released`), whether a platform admin turned it on for this trip early (`early`), and so whether it is on.
 */
export interface AdminTripSwitch {
  name: string;
  what: string;
  release: string;
  released: boolean;
  early: boolean;
  on: boolean;
}

/**
 * One look in the shared gallery: its key, the name it was saved under, the small summary a list card draws and the whole look
 * (a theme record, which names no trip) for the picker's preview and as a place to start from. `builtIn`: made with the app;
 * `mine`: saved by the signed-in account.
 */
export interface GalleryLook {
  id: string;
  name: string;
  look: PortalLook;
  theme: Theme;
  builtIn: boolean;
  mine: boolean;
}

/** GET /api/portal/new-trip: what the setup form needs to draw itself (for an account that may create trips). */
export interface NewTripSetup {
  /** The domain a trip's address sits under ("example.test"): the form shows it after the label. null: this deployment cannot make trips. */
  parent: string | null;
  /** The gallery's looks. */
  looks: GalleryLook[];
  /** The currencies the exchange-rate source publishes a daily rate for (roadmap D.3); null when it could not be asked. */
  rateCurrencies?: string[] | null;
  /** True when the host runs no assistant (`ASSISTANT=none`): the form promises none of its work (roadmap G.9). */
  by_hand?: boolean;
  /** True when the form asks whether this trip uses the assistant (roadmap G.11): the host has one and the feature is out. */
  assistant_choice?: boolean;
}

/** GET /api/trip/theme (a trip's owner): the trip's own look and the gallery to start from. */
export interface TripLookState {
  theme: Theme;
  looks: GalleryLook[];
  /** May this account add to the shared gallery (`trips.create` or `platform.admin`)? */
  canSave: boolean;
  /** The trip's own icon (roadmap 5.13); null: the seal tile drawn from the look. */
  icon: { id: string; source: IconSource } | null;
}

/** GET /api/admin/themes: the gallery for the platform admin, who may remove what people saved. */
export interface AdminLook {
  id: string;
  name: string;
  builtIn: boolean;
  /** The account that saved it (its address, as the admin page shows accounts); null for a built-in look. */
  saved_by: string | null;
}
