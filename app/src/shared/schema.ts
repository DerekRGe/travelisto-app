// Shared content contract between the repo data files, the build script
// (scripts/build-content.ts) and the React app. Every CSV in /data is
// validated against these schemas before a deploy.
import { z } from "zod";
import { parseSegments } from "./segments";
import { MAP_LABEL_MAX } from "./map-label";
import { STOP_ID } from "./stops";
import { ThemeSchema } from "./theme";
import { IconId } from "./trip-icon";
import { type PersonField, personShapeProblem } from "./plan/people";

// ---------- enums ----------
export const ItemStatus = z.enum([
  "suggested",
  "shortlisted",
  "chosen",
  "booked",
  "confirmed",
  "rejected",
]);
export type ItemStatus = z.infer<typeof ItemStatus>;

export const DayStatus = z.enum(["idea", "planned", "booked", "confirmed"]);

export const CitySlug = z.string().regex(/^[a-z][a-z0-9-]*$/);

const emptyToUndef = (v: unknown) => (v === "" || v === null ? undefined : v);
const optStr = z.preprocess(emptyToUndef, z.string().optional());
/**
 * A plan field that names a person (src/shared/plan/people.ts): an account id (or a reserved word the field allows), never a display name. The schema checks
 * the SHAPE; who is ON the trip is checked where the roster is known (the write routes, and `buildPlan`'s `people` option).
 */
const person = (field: PersonField) => optStr.refine((v) => !personShapeProblem(field, v), { error: (issue) => personShapeProblem(field, issue.input as string) ?? "not a person" });
const optNum = z.preprocess(
  (v) => (v === "" || v === null || v === undefined ? undefined : Number(v)),
  z.number().optional(),
);
const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "use ISO date YYYY-MM-DD")
  .refine((value) => {
    const [year, month, day] = value.split("-").map(Number);
    const parsed = new Date(Date.UTC(year, month - 1, day));
    return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day;
  }, "use a real calendar date");
const optDate = z.preprocess(
  emptyToUndef,
  isoDate.optional(),
);
const optTime = z.preprocess(
  emptyToUndef,
  z
    .string()
    .regex(/^\d{2}:\d{2}$/, "use 24h HH:MM")
    .refine((value) => Number(value.slice(0, 2)) < 24 && Number(value.slice(3)) < 60, "use a real 24-hour time")
    .optional(),
);
const yesNo = z.preprocess(
  (v) => (v === "" || v === undefined ? undefined : String(v).toLowerCase()),
  z.enum(["yes", "no"]).optional(),
);

// Columns every "decision-tracked" item has. `reason` is required when rejected.
const tracked = {
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "ids are kebab-case"),
  status: ItemStatus,
  decided_on: optDate,
  reason: optStr,
  source: optStr, // backlog id (bl-xxxx), research file path, or URL
  suggested_by: person("suggested_by"), // an account id, or `triage` for what the assistant suggested
  // Ballots (src/lib/ballots.ts): rows with the same `ballot` id form one short ballot (2–5 options) instead of the
  // derived one (shortlisted rows of one kind in one city); `ballot_closes` is its close date. Optional columns.
  ballot: z.preprocess(emptyToUndef, z.string().regex(/^[a-z0-9][a-z0-9-]{0,47}$/, "ballot ids are kebab-case").optional()),
  ballot_closes: optDate,
};

/**
 * Where an idea came from, for the item rows the group shops from (restaurants, shopping, experiences).
 * `source` keeps its meaning (a backlog id or a repo path); these two say what kind of source it was and link the
 * original. Same kinds as a Prepare tip's source, plus `idea`: a typed idea from a traveler, with no link.
 */
export const ItemSourceType = z.enum(["official", "research", "blog", "tiktok", "instagram", "youtube", "group", "idea"]);
export type ItemSourceType = z.infer<typeof ItemSourceType>;
/** The kinds that are somebody else's post: they should link it (build-content warns when they don't). */
export const LINKED_SOURCE_TYPES: readonly ItemSourceType[] = ["tiktok", "instagram", "youtube", "blog"];
const origin = {
  /** The day it was added to the plan (the idea's submission date, trip time; else the commit that added the row). */
  added_on: optDate,
  source_type: z.preprocess(emptyToUndef, ItemSourceType.optional()),
  source_url: z.preprocess(
    emptyToUndef,
    z
      .string()
      .refine((v) => /^https?:\/\/\S+$/i.test(v), "source_url must be an http(s) link")
      .optional(),
  ),
};

// Coordinates are WGS-84. A provider that returns GCJ-02 needs converting first (scripts/gcj2wgs.ts).
const geo = {
  lat: z.preprocess(emptyToUndef, z.coerce.number().min(-90).max(90).optional()),
  lng: z.preprocess(emptyToUndef, z.coerce.number().min(-180).max(180).optional()),
  name_local: optStr,
  address_local: optStr,
};

/**
 * The link from a trip's item to a place in the shared catalogue (src/shared/catalogue.ts, worker/catalogue.ts): just its id, `cp-` and
 * lowercase letters or digits. Nothing else about the place is stored on the row; the facts come from the catalogue when the plan is built
 * (src/shared/plan/catalogue.ts). Not on transport legs, and never in the family projection.
 */
export const CATALOG_ID = /^cp-[a-z0-9]{6,40}$/;
const catalogLink = {
  catalog_id: z.preprocess(emptyToUndef, z.string().regex(CATALOG_ID, "a catalogue id looks like cp-0123456789").optional()),
};

const refine = <T extends { status: string; reason?: string }>(s: z.ZodType<T>) =>
  s.refine((r) => r.status !== "rejected" || !!r.reason, {
    message: "rejected rows need a reason",
  });

// ---------- data/destinations.csv ----------
export const Destination = refine(
  z.object({
    ...tracked,
    ...catalogLink,
    name_en: z.string(),
    name_local: z.string(),
    lat: z.coerce.number().min(-90).max(90),
    lng: z.coerce.number().min(-180).max(180),
    order: optNum, // route order (1..n) for chosen cities
    arrive: optDate,
    depart: optDate,
    nights: optNum,
    day_trip_from: optStr, // e.g. sintra -> porto
    weather_note: optStr,
    summary: optStr,
  }),
);
export type Destination = z.infer<typeof Destination>;

// ---------- research/hotels/options.csv (existing file, extended) ----------
export const Hotel = refine(
  z.object({
    ...tracked,
    ...geo,
    ...catalogLink,
    city: z.string(), // display name as in the existing file, e.g. "Lisbon"
    category: optStr,
    tag: optStr, // top-pick | fallback
    name_en: z.string(),
    area: optStr,
    metro: optStr,
    room_type: optStr,
    beds: optStr,
    max_occ: optStr,
    occ_verified: optStr,
    est_local_night: optStr, // may be a range "700-950"
    rating: optStr,
    smoking: optStr,
    heights_note: optStr,
    pros: optStr,
    cons: optStr,
    source_url: optStr,
    /** Trip.com (or Booking.com) hotel page used for pre-filled price checks; falls back to source_url */
    booking_url: optStr,
    check_in: optDate,
    check_out: optDate,
  }),
)
  // The Bookings page, day pages and budget date a hotel only by its stay, so a chosen hotel needs one.
  .refine((r) => r.status !== "chosen" || (!!r.check_in && !!r.check_out), {
    message: "chosen hotels need check_in and check_out (the stay's dates)",
  })
  .refine((r) => !r.check_in || !r.check_out || r.check_in < r.check_out, { message: "check_out must be after check_in" });
export type Hotel = z.infer<typeof Hotel>;

// ---------- data/restaurants.csv ----------
export const Restaurant = refine(
  z.object({
    ...tracked,
    ...origin,
    ...geo,
    ...catalogLink,
    city: CitySlug,
    name_en: z.string(),
    tier: z.enum([
      "michelin-3",
      "michelin-2",
      "michelin-1",
      "bib",
      "michelin-selected",
      "black-pearl",
      "must-eat",
      "street-food",
      "local",
    ]),
    cuisine: optStr,
    price_local_pp: optStr,
    dishes: optStr, // "Peking duck 北京烤鸭; zhajiangmian 炸酱面"
    date: optDate,
    meal: z.preprocess(emptyToUndef, z.enum(["breakfast", "lunch", "dinner", "snack"]).optional()),
    needs_booking: yesNo,
    book_by: optDate,
    dietary_notes: optStr,
    url: optStr,
    /** The restaurant's MICHELIN Guide page (guide.michelin.com/en/…): photos and the inspectors' notes */
    michelin_url: optStr,
    notes: optStr,
    /** How long a meal here usually takes ("45m", "1.5h"; src/shared/duration.ts). Only when a source says so. */
    duration: optStr,
  }),
);
export type Restaurant = z.infer<typeof Restaurant>;

// ---------- data/shopping.csv ----------
export const Shop = refine(
  z.object({
    ...tracked,
    ...origin,
    ...geo,
    ...catalogLink,
    city: CitySlug,
    name_en: z.string(),
    kind: z.enum(["store", "market", "street", "mall"]),
    what: optStr,
    hours: optStr,
    metro: optStr,
    date: optDate,
    url: optStr,
    notes: optStr,
    // No `duration`: a shop is planned inside a shopping block (src/shared/blocks.ts), never with a time of its own.
  }),
);
export type Shop = z.infer<typeof Shop>;

// ---------- data/experiences.csv (tours, drivers, tickets, shows, activities, sights) ----------
export const Experience = refine(
  z.object({
    ...tracked,
    ...origin,
    ...geo,
    ...catalogLink,
    city: CitySlug,
    kind: z.enum(["tour", "driver", "ticket", "show", "activity", "sight"]),
    name_en: z.string(),
    date: optDate,
    start_time: optTime,
    duration: optStr,
    provider: optStr,
    price_local_pp: optStr,
    needs_booking: yesNo,
    booking_opens: optDate,
    book_by: optDate,
    heights_note: optStr,
    url: optStr,
    notes: optStr,
  }),
);
export type Experience = z.infer<typeof Experience>;

// ---------- data/transport.csv ----------
export const TransportLeg = refine(
  z.object({
    ...tracked,
    kind: z.enum(["flight", "hsr", "train", "car", "transfer", "metro", "bus", "boat"]),
    travelers: z.string().refine((v) => v.trim() !== "" && !personShapeProblem("travelers", v), { error: (issue) => personShapeProblem("travelers", issue.input as string) ?? "travelers is required: all, or account ids joined with +" }), // "all" | one id | ids joined with +
    date: isoDate,
    from_city: z.string(), // city slug or place (e.g. faraway)
    to_city: z.string(),
    from_place: optStr, // "Lisbon Airport"
    to_place: optStr,
    from_lat: z.preprocess(emptyToUndef, z.coerce.number().min(-90).max(90).optional()),
    from_lng: z.preprocess(emptyToUndef, z.coerce.number().min(-180).max(180).optional()),
    to_lat: z.preprocess(emptyToUndef, z.coerce.number().min(-90).max(90).optional()),
    to_lng: z.preprocess(emptyToUndef, z.coerce.number().min(-180).max(180).optional()),
    number: optStr, // G87 / MU740
    // each flight or train of the leg: "CX134 MEL T2 08:40 → HKG T1 14:50; CX312 HKG T1 17:05 → PEK T3 20:30" (shared/segments.ts)
    segments: z.preprocess(
      emptyToUndef,
      z
        .string()
        .refine((v) => parseSegments(v) !== null, "use \"CX134 MEL T2 08:40 → HKG T1 14:50; CX312 HKG 17:05 → PEK 20:30\" (terminal optional, +1 for next day)")
        .optional(),
    ),
    depart_time: optTime,
    arrive_time: optTime,
    arrive_date: optDate, // when arrival is on a later date
    duration: optStr,
    class: optStr,
    price_local_pp: optStr,
    on_sale: optDate,
    // the transport id this leg rides on: a drive in a hire car points at the hire, which is the one thing to book
    part_of: optStr,
    notes: optStr,
  }),
);
/** `traveler_ids`: the people `travelers` names, as account ids. Only the app's name view sets it (src/lib/plan-people.ts), beside the names it puts in `travelers`; the schema has no such field. */
export type TransportLeg = z.infer<typeof TransportLeg> & { traveler_ids?: string[] };

// ---------- data/places.csv (stations, airports, areas, misc pins) ----------
export const Place = refine(
  z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  /**
   * A place is `chosen` unless it was retired: a row with no status (every place before 2026-12-18) is a place the plan uses today. A retired place is
   * `rejected`, with a reason and the day, and every reader leaves it out (src/shared/plan/places.ts); the row is never deleted.
   */
  status: z.preprocess(emptyToUndef, ItemStatus.default("chosen")),
  decided_on: optDate,
  reason: optStr,
  ...catalogLink,
  city: z.string(),
  kind: z.enum(["station", "airport", "area", "sight", "hotel", "pickup", "other"]),
  name_en: z.string(),
  name_local: optStr,
  address_local: optStr,
  lat: z.coerce.number().min(-90).max(90),
  lng: z.coerce.number().min(-180).max(180),
  notes: optStr,
  /** yes: travelers only, never in the family plan (an event's typed address, often someone's home; decided 2026-12-14). */
  private: yesNo,
  }),
);
export type Place = z.infer<typeof Place>;

// ---------- data/prep-tasks.csv and data/prep-tips.csv (the Prepare section) ----------
// One row per real task (ticked per person, or once for the group) and one row per tip.
// Length limits keep the Prepare screens short as tips arrive from the backlog (docs/prepare-redesign.md).
export const PrepTopic = z.enum(["entry", "apps", "money", "phone", "health", "packing", "around", "bookings"]);
export type PrepTopic = z.infer<typeof PrepTopic>;
/**
 * Who ticks it: `all` (everyone for themselves), `group` (one tick counts for all), or some travelers by account id joined with "+"
 * (`<id>`, `<id>+<id>`; src/shared/plan/people.ts). The plan folder is built with no database, so who is ON the trip is not known here: the schema
 * checks the SHAPE, and the write routes and the check and publish match each id to the trip's roster (roadmap 3.11).
 */
export const PrepWho = z
  .string()
  .refine((w) => w.trim() !== "" && !personShapeProblem("who", w), { error: (issue) => personShapeProblem("who", issue.input as string) ?? "who must be all, group, or account ids joined with +" });
export type PrepWho = z.infer<typeof PrepWho>;

const NO_REPO_PATH = (s: string) => !/[\w-]+\/[\w./-]*\.(md|csv)\b/.test(s);
const shortText = (max: number) =>
  z.string().min(1).max(max, `keep it under ${max} characters`).refine(NO_REPO_PATH, "no repo paths in published text");
/** "a | b | c" in the CSV → ["a", "b", "c"] in the bundle. */
const pipeList = (maxItems: number, maxLen: number) =>
  z.preprocess(
    (v) => (typeof v === "string" ? v.split("|").map((s) => s.trim()).filter(Boolean) : (v ?? [])),
    z.array(shortText(maxLen)).max(maxItems, `at most ${maxItems} steps`),
  );
const prepTracked = {
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "ids are kebab-case"),
  topic: PrepTopic,
  status: z.enum(["active", "rejected"]),
  reason: optStr,
  decided_on: optDate,
};

export const PrepTask = z
  .object({
    ...prepTracked,
    title: shortText(80),
    /** First day it shows as "to do" (empty = already open). */
    opens: optDate,
    due: optDate,
    who: PrepWho,
    minutes: optNum,
    why: z.preprocess(emptyToUndef, shortText(160).optional()),
    steps: pipeList(5, 140),
    /** An app route (/bookings), a trip document (/documents/<id>, opened in the app's reader) or a URL (components/PlanLink.tsx). */
    link: optStr,
    /** Older checklist ids merged into this task: a tick on any of them still counts. */
    aliases: z.preprocess((v) => (typeof v === "string" ? v.split(/\s+/).filter(Boolean) : (v ?? [])), z.array(z.string())),
    /**
     * The plan items this task books (ids of flights, car hires, places to stay, dinners, activities; space-separated).
     * Once every one has a booking in the app the task is done for everyone, with no tick (src/shared/booked.ts).
     */
    items: z.preprocess((v) => (typeof v === "string" ? v.split(/\s+/).filter(Boolean) : (v ?? [])), z.array(z.string())),
    source: optStr,
    checked: optDate,
  })
  .refine((r) => r.status !== "rejected" || !!r.reason, { message: "rejected rows need a reason" })
  .refine((r) => r.status === "rejected" || (!!r.why && r.steps.length > 0 && !!r.minutes), { message: "active tasks need why, steps and minutes" })
  .refine((r) => !r.opens || !r.due || r.opens <= r.due, { message: "opens must be on or before due" });
export type PrepTask = z.infer<typeof PrepTask>;

export const PrepTipKind = z.enum(["do", "avoid", "know", "phrase", "fix"]);
export type PrepTipKind = z.infer<typeof PrepTipKind>;
export const PrepTip = z
  .object({
    ...prepTracked,
    kind: PrepTipKind,
    title: shortText(60),
    body: z.preprocess(emptyToUndef, shortText(240).optional()),
    /** The phrase in the local language, to show someone (phrase tips). */
    phrase: optStr,
    /** What to do, in order (fix tips). */
    steps: pipeList(7, 140),
    source_type: z.enum(["official", "research", "blog", "tiktok", "instagram", "youtube", "group"]),
    source_url: optStr,
    checked: optDate,
    added_by: person("added_by"),
    added_on: isoDate,
    backlog_id: optStr,
  })
  .refine((r) => r.status !== "rejected" || !!r.reason, { message: "rejected rows need a reason" })
  .refine((r) => r.kind !== "phrase" || !!r.phrase, { message: "phrase tips need phrase" })
  .refine((r) => r.kind !== "fix" || r.steps.length > 0, { message: "fix tips need steps" })
  .refine((r) => r.kind === "phrase" || r.kind === "fix" || !!r.body, { message: "tips need a body" })
  .refine((r) => r.source_type !== "official" || (!!r.source_url && !!r.checked), { message: "official tips need source_url and checked" });
export type PrepTip = z.infer<typeof PrepTip>;

// ---------- data/images.csv (one photo per item, stored in R2) ----------
// `file` names the photo in R2 (img/<file>-t.webp thumbnail, -m.webp for phones, -f.webp full size): the first
// 12 hex of the original's SHA-256, so a new photo gets a new URL. Several ids may share one file
// (every Cathay flight's logo, both drives to the Wall). Added with `npx tsx scripts/images.ts add …`.
export const IMAGE_FILE = /^[a-f0-9]{12}$/;
// `credited` (decided 2026-12-10): a photo of the place found online, shown with its credit and its source page; nobody checked a
// licence or asked. One rule everywhere: a trip's own photos and the shared catalogue take it alike.
// `uploaded` (decided 2026-12-15, roadmap O.9): a photo a traveler or owner took and uploaded from the place's sheet, with their account
// id and the day. It stays in its trip: the shared catalogue never takes one (src/shared/catalogue.ts).
// Which of these a deployment ADDS is its setting (src/shared/photo-rule.ts); a stored record of any of them stays valid.
export const IMAGE_PERMISSION = ["open-license", "public-domain", "permission-granted", "credited", "uploaded", "unresolved"] as const;
// `logo`: a brand's or operator's logo (a store with no photo we may show, an airline on a flight), on a white canvas;
// it shows in the stop's small tile, never as a big photo card, the day's hero, or on the family pages (src/shared/photos.ts).
export const IMAGE_KIND = ["photo", "logo"] as const;
const imageFields = {
  file: z.string().regex(IMAGE_FILE, "12 lowercase hex characters"),
  kind: z.preprocess(emptyToUndef, z.enum(IMAGE_KIND).optional()), // blank: a photo
  credit: optStr, // "Photo: Jane Doe / Wikimedia Commons"; for `credited`, the site or photographer as the source page names it
  license: optStr, // "CC BY-SA 4.0"; blank when no licence is established
  source_url: optStr, // the page the photo came from
  title: optStr, // the work's title on that page
  creator: optStr, // the author, as they ask to be named
  license_url: optStr, // the licence text
  modifications: optStr, // what we changed
  permission: z.enum(IMAGE_PERMISSION), // the basis for showing it; `credited`: its credit and source only; `unresolved` waits for the trip owner
  evidence: optStr, // where the permission (or the lack of one) was read; not needed for `credited` or `uploaded`
  checked_on: optStr, // ISO date of that check; for `credited`, the day the photo was found; for `uploaded`, the day it was uploaded
  uploaded_by: optStr, // `uploaded` only: the account id of the person who uploaded it (shown by name, never stored as one)
};
/** An http(s) address a browser can open: a credited photo's source page. */
const isWebPage = (s: string | undefined): boolean => {
  if (!s || /\s/.test(s)) return false;
  try {
    const u = new URL(s);
    return (u.protocol === "https:" || u.protocol === "http:") && !!u.hostname;
  } catch {
    return false;
  }
};
/**
 * THE rule for a photo's record: every photo (a trip's own, or one in the shared catalogue) is checked by it.
 * A `credited` photo needs the web page it came from, its credit and the day it was found, and claims no licence.
 * An `uploaded` photo needs the account id of whoever uploaded it and the day, and claims no licence.
 * Every other value is a permission record, as before 2026-12-10: where it was checked, when, and what that permission needs.
 * This is the shape of a record, which a stored one keeps whatever the deployment's setting; which records a deployment ADDS is the
 * setting's (`photoRuleProblems`, src/shared/photo-rule.ts), asked by every place that stores one.
 */
const imagePermissionRule = (r: { evidence?: string; checked_on?: string; permission: (typeof IMAGE_PERMISSION)[number]; license?: string; source_url?: string; modifications?: string; license_url?: string; creator?: string; credit?: string; uploaded_by?: string }, ctx: z.RefinementCtx) => {
  const need = (field: keyof typeof r, why: string) => {
    if (!r[field]) ctx.addIssue({ code: "custom", path: [field], message: why });
  };
  const dated = (why: string) => {
    if (!isoDate.safeParse(r.checked_on ?? "").success) ctx.addIssue({ code: "custom", path: ["checked_on"], message: why });
  };
  if (r.permission === "uploaded") {
    if (!r.uploaded_by?.trim() || /\s/.test(r.uploaded_by) || r.uploaded_by.length > 64) ctx.addIssue({ code: "custom", path: ["uploaded_by"], message: "an uploaded photo records who uploaded it: their account id" });
    dated("ISO date the photo was uploaded, a real calendar date");
    for (const field of ["license", "license_url"] as const)
      if (r[field]) ctx.addIssue({ code: "custom", path: [field], message: "an uploaded photo claims no licence: the person who took it added it to this trip" });
    return;
  }
  if (r.uploaded_by) ctx.addIssue({ code: "custom", path: ["uploaded_by"], message: "only an uploaded photo names who uploaded it" });
  if (r.permission === "credited") {
    if (!isWebPage(r.source_url)) ctx.addIssue({ code: "custom", path: ["source_url"], message: "a credited photo needs the web page it came from (http or https)" });
    if (!r.credit?.trim()) ctx.addIssue({ code: "custom", path: ["credit"], message: "a credited photo needs its credit: the site or photographer, as the source page names it" });
    dated("ISO date the photo was found, a real calendar date");
    for (const field of ["license", "license_url"] as const)
      if (r[field]) ctx.addIssue({ code: "custom", path: [field], message: "a credited photo claims no licence (one with a licence is open-license or public-domain)" });
    return;
  }
  need("evidence", "every photo records where its permission was checked");
  dated("ISO date of the licence check");
  if (r.permission === "unresolved") {
    if (r.license) ctx.addIssue({ code: "custom", path: ["license"], message: "an unresolved photo can't claim a licence" });
    return;
  }
  need("source_url", "needs the page it came from");
  need("modifications", "needs what we changed");
  if (r.permission === "open-license") {
    need("license", "needs its licence");
    need("license_url", "needs the licence link");
    need("creator", "needs its author");
  }
  if (r.permission === "public-domain") need("license", "needs its public-domain statement");
};
export const ImageRow = z.object({ id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/), ...imageFields }).superRefine(imagePermissionRule);
/** A photo's record without the item it belongs to: what the shared catalogue stores once per file (worker/catalogue.ts), by the same rule. */
export const ImageRecord = z.strictObject(imageFields).superRefine(imagePermissionRule);
export type ImageRecord = z.infer<typeof ImageRecord>;
export type ImageRow = z.infer<typeof ImageRow>;
/** What the app gets for an item's photo (the bundle's `images`, keyed by item id). The audit trail stays in the repo. */
export type ImageInfo = Omit<ImageRow, "id" | "creator" | "permission" | "evidence" | "checked_on">;

// ---------- budget/budget.csv (group totals, local currency) ----------
// The app reads the rows raw (Record<string, string>); this schema only validates them.
// item_id links a line to a hotel / experience / restaurant / transport id so the app can
// show that item's latest real price (price quote) in place of the estimate.
export const BudgetRow = z.object({
  category: z.string().min(1, "category is required"),
  item: z.string().min(1, "item is required"),
  city: optStr,
  date: optDate,
  est_local: optNum,
  est_usd: optNum,
  actual_local: optNum,
  actual_usd: optNum,
  status: optStr,
  notes: optStr,
  item_id: optStr,
});
export type BudgetRow = z.infer<typeof BudgetRow>;

// YAML front matter turns unquoted 2026-11-09 into a Date; normalise to ISO string.
const yamlDate = z.preprocess(
  (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : v),
  isoDate,
);

/** An instant: YAML reads an unquoted timestamp as a Date. Kept as an ISO string with a zone (Z or ±hh:mm). */
const yamlInstant = z.preprocess(
  (v) => (v instanceof Date ? v.toISOString() : v),
  z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/, "an ISO time with a zone, like YYYY-MM-DDT20:15:00+13:00"),
);

// ---------- itinerary/days/YYYY-MM-DD.md front matter ----------
// YAML reads unquoted 14:00 as base-60 (840); turn it back into HH:MM.
const yamlClock = z.preprocess(
  (v) => (typeof v === "number" ? `${String(Math.floor(v / 60)).padStart(2, "0")}:${String(v % 60).padStart(2, "0")}` : v),
  z.string().optional(),
);
/** An address inside the app: one leading slash, never a host (`//`), a backslash or a space ("/bookings", "/documents/doc-1"). */
export const isAppAddress = (s: string): boolean => /^\/(?![/\\])[^\s\\]*$/.test(s);
/** A link the plan may hold (a stop's `link`): an address inside the app, or an http(s) link. */
export const isPlanLink = (s: string): boolean => isAppAddress(s) || /^https?:\/\/\S+$/i.test(s);
const planLink = z
  .string()
  .trim()
  .refine(isPlanLink, "an app address like /documents/<id>, or an http(s) link");

export const DayStop = z.object({
  // What its key says after the day (src/shared/stops.ts pinStops): written by the engine, only where a reorder would change the key. Nobody types it.
  id: z.string().regex(STOP_ID, "not a stop id").optional(),
  // "09:00" or "morning".
  time: yamlClock,
  // When it ends ("18:00", after `time`): a planned length ("14:00–16:00") and every block's range (src/shared/blocks.ts).
  end: yamlClock,
  title: z.string(),
  // The name on the map when the title is long (src/shared/map-label.ts): "Hooker Valley track". Without it the map
  // shortens the title or uses the ref's name; `npm run validate` warns when that's still over MAP_LABEL_MAX.
  label: z.string().trim().min(1).max(MAP_LABEL_MAX, `a map label is at most ${MAP_LABEL_MAX} characters`).optional(),
  ref: z.string().optional(), // id from any data file
  // A block: the places it holds, unordered and untimed (item ids). `ref` is then the street or area, if any.
  refs: z.array(z.string()).optional(),
  kind: z
    .enum(["sight", "meal", "transport", "hotel", "shopping", "show", "activity", "free"])
    .optional(),
  notes: z.string().optional(),
  // Who this stop is for, when travelers are apart: account ids joined with + (src/shared/plan/people.ts). Stops with the same group sit together under one heading.
  group: z.string().refine((g) => !personShapeProblem("group", g), { error: (issue) => personShapeProblem("group", issue.input as string) ?? "group holds account ids" }).optional(),
  // How to get here from the previous stop, when researched (e.g. "Metro Line 2, about 25 min").
  // Without it the Day page shows an estimate from the map.
  travel: z.string().optional(),
  // The transport row (a drive or ride, `tr-…`) that `travel` describes, when it has one. The day map draws that leg
  // as a line from where it starts through this stop and the ones after it, and a drive in a hire car shows the hire's
  // booking. A drive is never a stop of its own (src/shared/stops.ts travelStopProblems).
  travel_ref: z.string().optional(),
  // A detour the day can do without (src/shared/stops.ts). The build also sets it from "(optional)" in the title.
  optional: z.boolean().optional(),
  // Something to open from the stop: a trip document ("/documents/<id>", opened in the app's reader), another page of the app, or an
  // http(s) link (components/PlanLink.tsx). Travelers only: the family plan leaves it out.
  link: planLink.optional(),
});
export const DayFrontMatter = z.object({
  date: yamlDate,
  city: z.string(), // city slug, or "transit"
  title: z.string(),
  summary: z.string().optional(), // one short line for the itinerary list ("Land in Lisbon, a walk in the gardens, dinner by the river")
  overnight: z.string().optional(), // hotel id or "in-flight"
  // Item id whose photo heads the Day page (a sight, a lookout, the town's dest- row). Without it the page
  // uses the first sight or activity stop with a photo, then the city's own photo, never a meal if it can help it.
  hero: z.string().optional(),
  status: DayStatus,
  weather: z.string().optional(),
  stops: z.array(DayStop).default([]),
});
export type Day = z.infer<typeof DayFrontMatter> & { html: string; path: string };

// ---------- data/changesets/*.md front matter ----------
export const ChangesetFrontMatter = z.object({
  id: z.string(),
  date: yamlDate,
  title: z.string(),
  proposed_by: person("proposed_by"), // an account id, or `triage` when the assistant wrote it; the card says so
  backlog_ids: z.array(z.string()).default([]),
  affects: z.array(z.string()).default([]), // item ids or routes
  accepted_on: yamlDate.optional(), // set by /triage-backlog once it passed (src/shared/proposals.ts)
  // Proposal timing (src/shared/proposals.ts). `published`: the instant it went live (quote it); without it the
  // worker's first-seen time counts. `closes`: a deadline instead of published + 48 h (a date = the end of that day,
  // trip time). `about_date`: the trip day it's about (it closes at the end of that day); otherwise the earliest
  // /itinerary/<date> in `affects`.
  published: yamlInstant.optional(),
  closes: z
    .preprocess(
      // An unquoted date reads as midnight UTC: keep it a date. Quote a time.
      (v) => (v instanceof Date ? (v.toISOString().endsWith("T00:00:00.000Z") ? v.toISOString().slice(0, 10) : v.toISOString()) : v),
      z.union([isoDate, yamlInstant]),
    )
    .optional(),
  about_date: yamlDate.optional(),
  // A group decision: everyone picks one option instead of approve / request changes. It's decided
  // when all travelers pick the same one; /triage-backlog then sets `chosen` and applies it.
  options: z
    .array(
      z.object({
        id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,47}$/),
        title: z.string(),
        summary: z.string().optional(),
        affects: z.array(z.string()).default([]), // the option cards it stands for (item ids)
      }),
    )
    .min(2)
    .optional()
    .refine((o) => !o || new Set(o.map((x) => x.id)).size === o.length, "option ids must be unique"),
  chosen: z.string().optional(), // set by /triage-backlog once everyone picked the same option
  // Who decides it (roadmap 5.8). `owner`: a big change (the trip profile says which) that only a trip owner approves or
  // declines, in the owner's review queue; travelers see it read-only. Without it the group answers it by its rules.
  decider: z.enum(["group", "owner"]).optional(),
  // What changes, field by field, for the owner's card: `target` an item id or a route, `field` its column,
  // `from` what it says now (else the card reads the current value from the plan), `to` what it would say.
  changes: z
    .array(z.object({ target: z.string().min(1), field: z.string().min(1), from: z.string().optional(), to: z.string() }).strict())
    .max(50)
    .optional(),
  // A suggested look: a whole theme (checked by the theme schema) or a gallery look's id. The owner's card opens it in
  // the trip's picker; only the owner's own Save applies it.
  look: z.union([ThemeSchema, z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/, "a gallery look's id")]).optional(),
  // A suggested trip icon (roadmap 5.13): the id of an image the routine stored (POST /api/triage/icons). With or without `look`.
  // The owner's card shows it; only the owner's button makes it the trip's icon.
  icon: IconId.optional(),
})
  .refine((c) => !c.chosen || c.options?.some((o) => o.id === c.chosen), "chosen must be one of the options")
  // An owner's pick (roadmap 5.7: the route sketches): `decider: owner` with `options` is one option chosen by a trip owner alone.
  .refine((c) => !(c.options && (c.look || c.icon)), "a suggested look or icon is approved or declined, not picked from options: drop the options")
  .refine((c) => !c.look || c.decider === "owner", "a suggested look is the owner's decision: add decider: owner")
  .refine((c) => !c.icon || c.decider === "owner", "a suggested icon is the owner's decision: add decider: owner");
export type Changeset = z.infer<typeof ChangesetFrontMatter> & { html: string };

// ---------- public/content/family.json (src/shared/family-plan.ts) ----------
// What family members may receive, field by field. Objects are strict: the projection copies only
// these keys, so a new CSV column stays private until it's added here on purpose. The built file is
// checked against this before anything is published. Family see decided items only.
const familyChosen = z.literal("chosen");
const optText = z.string().optional();
const optCoord = z.number().optional();
const familyRow = { id: z.string(), status: familyChosen, lat: optCoord, lng: optCoord, name_local: optText, city: z.string(), name_en: z.string() };

export const FamilyDestination = z.strictObject({
  id: z.string(),
  status: familyChosen,
  name_en: z.string(),
  name_local: z.string(),
  lat: z.number(),
  lng: z.number(),
  order: optCoord,
  arrive: optText,
  depart: optText,
  nights: optCoord,
  day_trip_from: optText,
});
export const FamilyHotel = z.strictObject({ ...familyRow, address_local: optText, area: optText, check_in: optText, check_out: optText });
export const FamilyRestaurant = z.strictObject({ ...familyRow, cuisine: optText, date: optText, meal: optText });
export const FamilyExperience = z.strictObject({ ...familyRow, kind: z.string(), date: optText, start_time: optText, duration: optText });
export const FamilyShop = z.strictObject({ ...familyRow, kind: z.string(), date: optText });
export const FamilyPlace = z.strictObject({ id: z.string(), city: z.string(), kind: z.string(), name_en: z.string(), name_local: optText, lat: z.number(), lng: z.number() });
export const FamilyLeg = z.strictObject({
  id: z.string(),
  status: familyChosen,
  kind: z.enum(["flight", "hsr", "train"]),
  travelers: z.string(),
  date: z.string(),
  from_city: z.string(),
  to_city: z.string(),
  from_place: optText,
  to_place: optText,
  from_lat: optCoord,
  from_lng: optCoord,
  to_lat: optCoord,
  to_lng: optCoord,
  number: optText,
  depart_time: optText,
  arrive_time: optText,
  arrive_date: optText,
  duration: optText,
  segments: optText,
});
// key: the stop's key (src/shared/stops.ts), so the worker can apply the travelers' saved order (src/shared/stop-order.ts).
// optional_key: an optional stop's key. The worker drops the stop unless the travelers marked it Went. It drops both keys.
// end: when it ends ("18:00"). places: a block's places by name (src/shared/blocks.ts); their rows stay travelers-only until chosen.
export const FamilyStop = z.strictObject({ time: optText, end: optText, title: z.string(), label: optText, ref: optText, places: z.array(z.string()).optional(), kind: optText, group: optText, key: optText, optional_key: optText });
// uploaded_by: an uploaded photo's account id in the plan; followers are served the person's name in its place (family-plan.ts withPeopleNames).
export const FamilyImage = z.strictObject({ file: z.string(), credit: optText, license: optText, source_url: optText, title: optText, license_url: optText, modifications: optText, uploaded_by: optText });
export const FamilyDay = z.strictObject({
  date: z.string(),
  city: z.string(),
  title: z.string(),
  summary: optText,
  overnight: optText,
  weather: optText,
  status: z.literal("planned"),
  stops: z.array(FamilyStop),
  html: z.literal(""),
  path: z.string(),
});
export const FamilyPlan = z.strictObject({
  generatedAt: z.string(),
  commit: optText,
  trip: z.strictObject({ start: z.string(), end: z.string(), overviewHtml: z.literal("") }),
  destinations: z.array(FamilyDestination),
  hotels: z.array(FamilyHotel),
  restaurants: z.array(FamilyRestaurant),
  shopping: z.array(FamilyShop),
  experiences: z.array(FamilyExperience),
  transport: z.array(FamilyLeg),
  places: z.array(FamilyPlace),
  prepTasks: z.tuple([]),
  prepTips: z.tuple([]),
  images: z.record(z.string(), FamilyImage),
  days: z.array(FamilyDay),
  changesets: z.tuple([]),
  budget: z.strictObject({ rows: z.tuple([]), summaryHtml: z.literal("") }),
  pages: z.tuple([]),
});

// ---------- generated output (public/content/*.json) ----------
export type Section = "trip" | "explore" | "prepare" | "collaborate";

export interface PageMeta {
  slug: string; // route path without leading slash, e.g. "food/michelin-guide"
  title: string;
  section: Section;
  group: string; // route group, e.g. "food", "prepare", "hotels"
  path: string; // repo path
  updated?: string; // ISO date from git
  order: number;
  icon?: string;
  summary?: string;
  /** Prepare guides: the topic they explain (front matter `topic`). */
  topic?: PrepTopic;
  /** Prepare guides: the "In 30 seconds" bullets (front matter `tldr`, exactly 3). */
  tldr?: string[];
}
export interface Page extends PageMeta {
  html: string;
  headings: { id: string; text: string; depth: number }[];
  tasks: { id: string; text: string; done: boolean }[]; // "- [ ]" items (per-person ticks)
}

export interface Budget {
  /** Raw budget/budget.csv rows (validated against BudgetRow at build time). */
  rows: Record<string, string>[];
  summaryHtml: string;
}

export interface ContentBundle {
  generatedAt: string;
  commit?: string;
  trip: { start: string; end: string; overviewHtml: string };
  destinations: Destination[];
  hotels: Hotel[];
  restaurants: Restaurant[];
  shopping: Shop[];
  experiences: Experience[];
  transport: TransportLeg[];
  places: Place[];
  /** The Prepare section: tasks and tips (rejected rows kept for history; the app shows active ones). */
  prepTasks: PrepTask[];
  prepTips: PrepTip[];
  /** Photos by item id (data/images.csv); the bytes are in R2, served at /api/img/<file>-t|m|f.webp. */
  images: Record<string, ImageInfo>;
  days: Day[];
  changesets: Changeset[];
  budget: Budget;
  pages: PageMeta[];
}
