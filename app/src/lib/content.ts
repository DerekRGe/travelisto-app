/**
 * Read-only plan data built from the repo (scripts/build-content.ts).
 *
 *   const { data } = useContent();   // ContentBundle, loaded once and cached
 *   const { pages } = usePages();    // Page[] with html, lazy (only DocPage & search need it)
 *   const page = usePage("prepare/apps");
 *
 * Every collection may be empty; always render an EmptyState rather than crash.
 *
 * Family members load family.json (and no pages); travelers load content.json and pages.json. Until the
 * role is known the plan comes straight from the network. See content-urls.ts and the cache rules in vite.config.ts.
 *
 * The bundle is split by role (src/shared/plan-split.ts). Everyone gets the public part; travelers
 * also get /api/plan/private (budget, bookings and budget pages, prices), folded in here. The worker
 * refuses it to family members (403), and it's dropped from memory if the account turns out to be family.
 *
 * In Spanish the same files come from /content/es-MX/ (translated at deploy, scripts/translate-content.ts)
 * and /api/plan/private?lang=es-MX. A missing translation falls back to the English file. Changing the
 * language reloads all three.
 *
 * The private part has its own state, so a failure never looks like "no costs":
 *
 *   const { data, private: priv } = useContent();
 *   priv.status   // "none" (family / not a traveler) | "loading" | "ready" | "error" | "mismatch"
 *   priv.reload() // Retry
 *
 * It's fetched again by itself when the browser comes back online and when the people layer reconnects. It is not
 * asked for (nor shown) until /api/me has confirmed the account or proved the device offline (A4): the remembered
 * account may not be the one signed in.
 *
 * Version rule: content.json and private.json come from the same build (scripts/build-content.ts), so
 * their `generatedAt` must match (translations keep it). They can differ when one came from the network
 * and the other from an offline copy. Then the older one is fetched again, once per pair. If they still
 * differ (offline, both copies saved at different times), the private part is still merged, because
 * its prices and pages are keyed by id and slug and an older copy beats nothing abroad, but the
 * status is "mismatch" so pages can say the costs may be out of date and offer Retry.
 */
import { withDayWords } from "@/shared/stop-edits";
import { useEffect, useMemo } from "react";
import { type ExploreAdded, keepAdded, withExploreAdded } from "@/shared/explore-added";
import { mergePrivate, mergePrivatePages, type PrivatePlan } from "@/shared/plan-split";
import type { ContentBundle, Page, PageMeta } from "@/shared/schema";
import type { PhotoUpload } from "@/shared/api";
import { partiesOf, withBookings } from "./booked";
import { useOptionalPeople } from "./people";
import { createResource, fetchJson } from "./resource";
import { type ContentAudience, contentAudience, contentUrls, onContentAudienceChange, onContentReset, onPlanPublished, UNCONFIRMED_HEADER } from "./content-urls";
import { pruneRoleContent } from "./offline";
import { onLangChange, t } from "@/i18n";
import { planLookup, withPlanNames } from "./plan-people";

/** The translated file, or the English one if this deploy has none (or it fails to load). */
async function inLang<T>(pick: (u: ReturnType<typeof contentUrls>) => string): Promise<T> {
  const audience = contentAudience();
  lastAudience = audience;
  // Before /api/me answers, the role isn't known: straight to the network, never a cached copy.
  const init = audience === "unknown" ? { headers: { [UNCONFIRMED_HEADER]: "unconfirmed" } } : undefined;
  const url = pick(contentUrls(undefined, audience));
  const en = pick(contentUrls("en", audience));
  if (url === en) return fetchJson<T>(en, init);
  return fetchJson<T>(url, init).catch(() => fetchJson<T>(en, init));
}

/** Which plan was last asked for; the people layer reports when it should change. */
let lastAudience: ContentAudience = contentAudience();

const contentResource = createResource(() => inLang<ContentBundle>((u) => u.content));
const pagesResource = createResource(() => (contentAudience() === "family" ? Promise.resolve<Page[]>([]) : inLang<Page[]>((u) => u.pages)));
/** null: not a traveler (401/403). A failure (offline with no saved copy) stays an error and is retried. */
const privateResource = createResource(async (): Promise<PrivatePlan | null> => {
  // A device known to be family's: it would only be refused. Only the first load, with no role yet, asks and gets its 403.
  if (contentAudience() === "family") return null;
  const res = await fetch(contentUrls().private, { credentials: "same-origin" });
  if (res.status === 401 || res.status === 403) return null;
  if (!res.ok || !(res.headers.get("content-type") ?? "").includes("json")) throw new Error(`/api/plan/private: ${res.status}`);
  return (await res.json()) as PrivatePlan;
});

onLangChange(() => {
  for (const r of [contentResource, pagesResource, privateResource]) if (r.get().status !== "idle") r.load(true).catch(() => {});
});

// The account or role changed: nothing in memory may outlive it, and a slow answer may not land afterwards.
onContentReset(() => {
  for (const r of [contentResource, pagesResource, privateResource]) r.reset();
  versionRetried.clear();
  keptAdded = [];
  // A read of a published version still on its way belongs to the account that is gone: it counts for nobody and holds nothing.
  publishEpoch++;
  publishReading.clear();
  publishStale.clear();
});
// /api/me settled the role for the first time (or it went from family to traveler): load the file that belongs to it.
onContentAudienceChange(() => {
  if (contentAudience() === lastAudience) return;
  if (contentResource.get().status !== "idle") contentResource.load(true).catch(() => {});
  if (pagesResource.get().status !== "idle") pagesResource.load(true).catch(() => {});
  else warmPages();
});

/**
 * A known traveler's guides (pages.json) are fetched once the plan has loaded, whatever screen is open,
 * so the service worker keeps them for offline use. Home used to load them on every visit (Prepare's list);
 * the trip and after-trip Homes don't, and a guide first opened abroad with no signal would be missing.
 * Never before the role is known: an unconfirmed answer isn't cached anyway, and family members get no pages.
 */
function warmPages() {
  if (contentAudience() !== "traveler" || pagesResource.get().status !== "idle") return;
  contentResource
    .load()
    .then(() => {
      if (contentAudience() === "traveler" && pagesResource.get().status === "idle") pagesResource.load().catch(() => {});
    })
    .catch(() => {});
}

/** Public/private version pairs already refetched once (the version rule above). */
const versionRetried = new Set<string>();

/** When the public and private parts are from different builds, fetch the older side again. Returns whether it did. */
function refetchOlder(): boolean {
  const pubV = contentResource.get().data?.generatedAt;
  const privV = privateResource.get().data?.generatedAt;
  if (!pubV || !privV || pubV === privV) return false;
  if (privV < pubV) privateResource.load(true).catch(() => {});
  else {
    contentResource.load(true).catch(() => {});
    if (pagesResource.get().status !== "idle") pagesResource.load(true).catch(() => {});
  }
  return true;
}

// Back online: whatever failed to load is fetched again (the people layer may not change, so no hook would),
// and a version mismatch gets another try (offline, the refetch only found the same old copy).
if (typeof window !== "undefined")
  window.addEventListener("online", () => {
    for (const r of [contentResource, pagesResource, privateResource]) if (r.get().status === "error") r.load(true).catch(() => {});
    refetchOlder();
  });

/** The published plan changed under this page (a roll back): fetch all three parts again; what is on screen stays until the new copy lands. */
export function reloadPublishedPlan() {
  for (const r of [contentResource, pagesResource, privateResource]) if (r.get().status !== "idle") r.load(true).catch(() => {});
}
/** The plan was published: read the files again, so every page shows it now (the edit screens call this after a publish). */
export const reloadPlan = (): void => {
  for (const r of [contentResource, pagesResource, privateResource]) if (r.get().status !== "idle") r.load(true).catch(() => {});
};

/**
 * How many times one published version may be answered with an older copy (a cache that keeps serving it) before the page stops
 * asking for it. A failed read is not counted: it needs a new signal to be tried again, and /api/state's own cadence is the pause.
 */
export const PUBLISH_STALE_LIMIT = 3;
/** Published versions being read now: a second signal for the same version starts nothing. */
const publishReading = new Set<string>();
/** Published version -> how many reads of it came back older than it. Cleared with the account's plan. */
const publishStale = new Map<string, number>();
/** Bumped when the account's plan is dropped: a read that began before it belongs to nobody on screen. */
let publishEpoch = 0;

/**
 * Someone else published (a traveler on another phone, or the routine): the plan on this page is older than the trip's current version,
 * so read it again. A published version's files carry its publish time as `generatedAt` (worker/plan/publish.ts), so the two compare.
 * What is remembered is not "asked once" but what happened: a read that failed leaves the version for the next signal; one that came
 * back older counts, and after PUBLISH_STALE_LIMIT of those the page stops asking (a stale cache must not make a loop); one that
 * brought it is done, since the page then holds it and it is no longer newer than the page. Signals during a read start no second read.
 */
onPlanPublished((publishedAt) => {
  const have = contentResource.get().data?.generatedAt;
  if (!have || have >= publishedAt || publishReading.has(publishedAt) || (publishStale.get(publishedAt) ?? 0) >= PUBLISH_STALE_LIMIT) return;
  publishReading.add(publishedAt);
  const epoch = publishEpoch;
  // The guides and the travelers' part follow as before; the plan itself decides whether this version was taken.
  for (const r of [pagesResource, privateResource]) if (r.get().status !== "idle") r.load(true).catch(() => {});
  contentResource
    .load(true)
    .then((data) => {
      if (epoch !== publishEpoch) return;
      if ((data.generatedAt ?? "") >= publishedAt) publishStale.delete(publishedAt);
      else publishStale.set(publishedAt, (publishStale.get(publishedAt) ?? 0) + 1);
    })
    .catch(() => {})
    .finally(() => {
      if (epoch === publishEpoch) publishReading.delete(publishedAt);
    });
});

/** Kick off the content fetch early (called from main.tsx). */
export const preloadContent = () => {
  // A finished upgrade may have just restored files that failed to load: try those again.
  void pruneRoleContent().then((moved) => {
    if (moved) for (const r of [contentResource, pagesResource]) if (r.get().status === "error") r.load(true).catch(() => {});
  });
  contentResource.load().catch(() => {});
  // Not the private part: it waits until the account is confirmed (usePrivatePlan).
  warmPages();
};

export type PrivateStatus = "none" | "loading" | "ready" | "error" | "mismatch";

export interface PrivatePlanState {
  status: PrivateStatus;
  /** Merged into the plan when status is "ready" or "mismatch". */
  data: PrivatePlan | null;
  error?: Error;
  reload: () => void;
}

/** The travelers' part of the plan and its state ("none" for family members). */
export function usePrivatePlan(): PrivatePlanState {
  const people = useOptionalPeople();
  const r = privateResource.use(false);
  const pub = contentResource.use();
  const isFamily = people?.isFamily ?? false;
  const email = people?.me?.email;
  const connection = people?.connection;
  // Only once we know this is a traveler (a cached copy could otherwise show before /api/me answers).
  const traveler = (people ? people.isTraveler : true) && !isFamily;
  // A4: the private part is asked for, and shown, only once /api/me has confirmed the account (or proved this device
  // offline, when the last copy is this device's own). Before that, and while an account switch clears the previous
  // account's copies, the remembered account may not be the signed-in one. Not the whole sync: /api/state may be slow
  // or rate limited, and the private part does not depend on it.
  const confirmed = !people || people.accountConfirmed;
  const idle = r.status === "idle";
  useEffect(() => {
    if (traveler && confirmed && idle) privateResource.load().catch(() => {});
  }, [traveler, confirmed, idle]);
  const failed = r.status === "error" || (r.status === "ready" && !r.data);
  // A traveler who signed in after a refusal, or whose connection came back, gets it now.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the account, its confirmation or the connection changes
  useEffect(() => {
    if (email && !isFamily && confirmed && connection !== "offline" && failed) r.reload();
  }, [email, isFamily, confirmed, connection]);
  const privV = r.data?.generatedAt;
  const pubV = pub.data?.generatedAt;
  const mismatch = traveler && !!privV && !!pubV && privV !== pubV;
  useEffect(() => {
    if (!mismatch || !privV || !pubV) return;
    const key = `${pubV}|${privV}`;
    if (versionRetried.has(key)) return;
    versionRetried.add(key);
    // Fetch the older side again; online that brings the matching copy.
    refetchOlder();
  }, [mismatch, privV, pubV]);

  // Retry: on a mismatch, the older side (which may be the public plan); otherwise the private part.
  const reload = mismatch ? () => void refetchOlder() : r.reload;
  if (!traveler) return { status: people?.connection === "loading" && !people.viewer ? "loading" : "none", data: null, reload };
  if (!confirmed || r.status === "idle" || r.status === "loading") return { status: "loading", data: null, reload };
  if (r.status === "error") return { status: "error", data: null, error: r.error, reload };
  // 401/403 for someone we think is a traveler: the session needs renewing; nothing to show.
  if (!r.data) return { status: "error", data: null, reload };
  return { status: mismatch ? "mismatch" : "ready", data: r.data, error: r.error, reload };
}

/** The hand-added options last joined to the plan (`keepAdded`): one a publish just took out of the people layer stays until the page holds that plan. Dropped with the account's plan. */
let keptAdded: ExploreAdded[] = [];

/**
 * The plan with the place photos travelers uploaded since the last publish (`photo_uploads` in the people layer, roadmap O.9): each takes
 * its item's place in `images`, so the group sees it at once. A publish puts it in the plan itself.
 */
export function withPhotoUploads(content: ContentBundle, uploads: readonly PhotoUpload[] | undefined): ContentBundle {
  if (!uploads?.length) return content;
  return { ...content, images: { ...content.images, ...Object.fromEntries(uploads.map((u) => [u.item_id, u.photo])) } };
}

/** The plan from the repo, with bookings from the app (D1) applied: a booked item has `status: "booked"`. */
export function useContent() {
  const r = contentResource.use();
  const priv = usePrivatePlan();
  const people = useOptionalPeople();
  const bookings = people?.state?.bookings;
  const roster = people?.state?.people;
  // Who travelers said each to-book item is for (issue #76): an item booked for only some of them is not booked yet.
  const parties = people?.state?.booking_parties;
  // A traveler is read the plan by account ids and shown names from the roster; followers are served the names (worker/assets.ts).
  const byName = !!people && people.isTraveler && !people.isFamily;
  // Explore options added by hand since the last publish (src/shared/explore-added.ts): travelers see them at once, in their own lists.
  const added = byName ? people?.state?.explore_added : undefined;
  // When the trip's current plan was published: an option a publish just folded in is kept until this page has read that plan.
  const publishedAt = byName ? people?.state?.plan_published_at : undefined;
  // Place photos travelers uploaded since the last publish (roadmap O.9): shown at once, in their item's place.
  const uploads = byName ? people?.state?.photo_uploads : undefined;
  // A day's title and summary as changed on the day (src/shared/stop-edits.ts): laid over here, so every page reads them. Followers' plan has them already.
  const dayEdits = byName ? people?.state?.stop_edits : undefined;
  const data = useMemo(() => {
    const published = r.data && mergePrivate(r.data, priv.data);
    if (byName && published) keptAdded = keepAdded(keptAdded, added, published.generatedAt, publishedAt);
    const merged = published && withPhotoUploads(withExploreAdded(withDayWords(published, dayEdits), byName ? keptAdded : undefined), uploads);
    return withBookings(merged && byName ? withPlanNames(merged, planLookup(roster), t.common.someone) : merged, bookings, partiesOf(parties));
  }, [r.data, priv.data, bookings, byName, roster, parties, added, publishedAt, uploads, dayEdits]);
  return r.status === "ready" ? { ...r, data: data ?? r.data, private: priv } : { ...r, private: priv };
}

export function usePages() {
  const r = pagesResource.use();
  const priv = usePrivatePlan();
  const pages = useMemo(() => r.data && mergePrivatePages(r.data, priv.data), [r.data, priv.data]);
  const bySlug = useMemo(() => new Map((pages ?? []).map((p) => [p.slug, p])), [pages]);
  return { ...r, pages, bySlug, private: priv };
}

export function usePage(slug: string) {
  const r = usePages();
  return { ...r, page: r.bySlug.get(slug) };
}

/** Page metadata for one route group, sorted by `order` then title. */
export function groupPages(pages: PageMeta[] | undefined, group: string): PageMeta[] {
  return (pages ?? [])
    .filter((p) => p.group === group)
    .sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
}

/** Repo path -> page slug (for "source" links like research/food/michelin-guide.md). */
export function slugForPath(pages: PageMeta[] | undefined, repoPath: string): string | undefined {
  const clean = repoPath.replace(/^\.?\//, "").split("#")[0];
  return pages?.find((p) => p.path === clean)?.slug;
}
