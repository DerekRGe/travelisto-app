/**
 * Where each table lives: in the shared database (D1, one for the whole engine) or in a trip's own database (a
 * SQLite Durable Object per trip, worker/trip-db/). ONE map, here. The default is the trip: a table is shared only
 * when it is platform plumbing or a cache of public facts that no trip owns. People-ish tables (family, prefs,
 * push subscriptions, ...) are per-trip for now; phase 2 turns people into accounts and moves what belongs to them.
 *
 * Code takes its handle from the home of the table it touches: `tripData()` (worker/trip-context.ts) for "trip",
 * `env.DB` for "shared". A statement never mixes the two. worker/table-homes.test.ts fails when a migration adds a
 * table that is not listed here; the Worker test harness (worker/test-harness.ts) refuses a statement run against
 * the wrong database, so a table used through the wrong handle fails in the test that reaches it.
 *
 * The trip databases also receive the few tables whose home is "shared" (their migration files are applied there
 * too, old files are never edited) and the shared D1 keeps the trip tables it no longer uses: both stay empty.
 */
export type Home = "shared" | "trip";

export const TABLE_HOMES = {
  // ---- shared ----
  trips: "shared", // the hostname -> trip index, each trip's settings and its theme
  themes: "shared", // the gallery of looks a trip copies from
  log_lines: "shared", // platform logs (warn/error lines kept 90 days)
  log_rollup: "shared", // daily log counts, before they were kept per trip (migration 0075); read-only history
  log_rollup_trip: "shared", // daily log counts per trip (empty trip_id: the platform's own)
  file_copy_runs: "shared", // the second copy of each trip's files: when it was last checked (worker/file-copies.ts)
  file_copy_gone: "shared", // copies whose file is gone, kept 30 days from then
  api_rate_limits: "shared", // per-minute request counters (platform abuse limit)
  link_previews: "shared", // cache of what a web page's title and picture are, each row named by its trip and address (worker/link-preview.ts)
  // The place and photo catalogue (migration 0064, roadmap 3.5): public facts and permitted photos, stored once for every trip. A trip links with `catalog_id`.
  catalog_places: "shared",
  catalog_photos: "shared", // one row per photo file, with its permission record
  catalog_place_photos: "shared",
  // Accounts (migrations 0052, 0053): people, sessions and who belongs to which trip. A trip's database holds no list of people.
  user: "shared", // Better Auth: one row per account
  session: "shared",
  account: "shared", // Better Auth's per-provider rows (passwords are off, so this holds nothing yet)
  verification: "shared", // sign-in codes, hashed
  rateLimit: "shared", // Better Auth's own per-address limiter
  trip_members: "shared", // trip_id + user_id -> owner / traveler / follower, and the display name trip data uses
  invitations: "shared", // pending, accepted and revoked invitations (token stored hashed)
  account_grants: "shared", // trips.create, platform.admin
  feedback: "shared", // reports about the app, kept before and after they become a GitHub issue (migration 0079, roadmap U.7)
  routine_reports: "shared", // what a routine run found wrong with the engine, kept before and after it becomes a GitHub issue (migration 0091)
  account_prefs: "shared", // the language a person chose on their account (migration 0078, roadmap U.2)
  // The agent's way in (migration 0070, roadmap 5.0): runs claimed for one trip each (token stored hashed), and the platform's own state (the routine's fire).
  agent_runs: "shared",
  platform_meta: "shared",
  account_disabled: "shared", // accounts a platform admin turned off: no sign-in, sessions ended, rows kept (migration 0081, roadmap U.5b)
  trip_deletions: "shared", // a trip being deleted, or deleted: its stage and its export (migration 0082, roadmap U.5c)
  trip_storage: "shared", // each trip's database size and file bytes, counted daily for the usage dashboard (migration 0083, roadmap U.5d)
  admin_changes: "shared", // what a platform admin changed on a trip or an account, and who (migration 0080, roadmap U.5a)
  trip_switches: "shared", // feature switches a platform admin turned on for one trip before their release (migration 0104, roadmap O.11)

  // ---- one trip ----
  access_revocations: "trip",
  availability: "trip", // a traveler's unavailable hours on a trip day (migration 0094, issue 73)
  photo_requests: "trip", // a traveler asked for another photo of a place (migration 0100)
  approvals: "trip",
  attachments: "trip",
  backlog: "trip",
  booking_events: "trip",
  booking_refunds: "trip",
  booking_reports: "trip",
  change_events: "trip",
  checkins: "trip",
  checklist: "trip",
  comments: "trip",
  content_translations: "trip",
  expense_receipts: "trip",
  expense_tombstones: "trip",
  expenses: "trip",
  fx_rates: "trip", // public facts, but quoted against the TRIP's local currency (no base-currency column), so two trips cannot share a row. Read by Workers from before D.3 only.
  fx_days: "trip", // the same, for any of the trip's currencies (roadmap D.3, migration 0085)
  family_events: "trip",
  family_members: "trip",
  inbound_email_ingests: "trip",
  inbound_emails: "trip",
  item_owners: "trip",
  booking_parties: "trip", // who a to-book item is meant to cover, where a traveler changed it (migration 0095, issue #76)
  journal_photos: "trip",
  journal_post_items: "trip",
  journal_posts: "trip",
  journal_reactions: "trip",
  journal_replies: "trip",
  journal_seen: "trip",
  journal_translations: "trip",
  video_credits: "trip", // video services' credits spent for this trip (migration 0073, roadmap 5.10)
  run_writes: "trip", // every write an agent run made, with its run id (migration 0072)
  meta: "trip", // triage mark, group rules, weather and family-access marks: all one trip's
  notify_journal_pending: "trip",
  notify_log: "trip",
  notify_marks: "trip",
  notify_pending: "trip",
  notify_prefs: "trip",
  notify_zone: "trip",
  pending_r2_deletions: "trip", // retry queue of THIS trip's files; filled by statements that also read journal_photos/attachments
  // The trip's plan (migration 0062, roadmap 3.1): the source records of its CSV and markdown files, as JSON, read by worker/plan/store.ts.
  plan_items: "trip", // destinations, hotels, restaurants, shopping, experiences, transport and places (one id namespace)
  plan_prep_tasks: "trip",
  plan_prep_tips: "trip",
  plan_days: "trip", // one row per day file: front matter (stops included) and markdown
  plan_pages: "trip", // one row per published markdown file
  plan_changesets: "trip",
  plan_budget_rows: "trip",
  plan_images: "trip",
  plan_aliases: "trip",
  plan_retired_facts: "trip",
  plan_notes: "trip", // text files tools read that are not pages (translation glossary and overrides)
  plan_versions: "trip", // every publish, with the files it built (written from roadmap 3.2)
  plan_changes: "trip", // the change log of the plan tables (written from roadmap 3.4)
  plan_revision: "trip", // the one counter every plan row's revision is taken from (migration 0074, roadmap H.8)
  plan_fence: "trip", // empty between batches: a condition a batch must meet to be stored (migration 0074, roadmap H.8)
  prep_custom: "trip",
  prep_overrides: "trip",
  price_quotes: "trip",
  proposal_outcomes: "trip",
  push_subscriptions: "trip",
  resources: "trip", // links and files given to the trip for planning (migration 0071, roadmap 5.6)
  // What the routine found on the trip's own sites to search, and the pages it has read there (migration 0101, worker/discovery.ts).
  discovery_runs: "trip",
  discovery_items: "trip",
  discovery_pages: "trip",
  documents: "trip", // PDFs prepared for the travelers to read, one row per document (migration 0092, roadmap F.1)
  document_files: "trip", // a document's title and file in one language, with its version (migration 0092)
  spend_prompt_dismissals: "trip",
  stop_edits: "trip",
  stop_orders: "trip",
  stop_outcomes: "trip",
  translations: "trip",
  usage_events: "trip",
  user_prefs: "trip",
  user_seen: "trip",
  votes: "trip",
  weather_forecasts: "trip", // keyed by a city slug that the trip's own days define, so two trips' "porto" are two places
  wrap_up_days: "trip",
  request_days: "trip", // requests to the trip's address, one row a day, for the usage dashboard (migration 0084, roadmap U.5d)
  write_receipts: "trip", // idempotency keys: a retried write is the same trip's write
} as const satisfies Record<string, Home>;

// Keys are the tables' real names (Better Auth's `rateLimit` is camel case); a statement's table names are looked up in lower case.
const HOMES_LOWER = new Map(Object.entries(TABLE_HOMES).map(([k, v]) => [k.toLowerCase(), v as Home]));
export const homeOf = (table: string): Home | undefined => HOMES_LOWER.get(table.toLowerCase());

/** The table names a statement reads or writes (FROM, JOIN, INTO, UPDATE, DELETE FROM, REPLACE INTO), lower case. */
export function tablesIn(sql: string): string[] {
  const bare = sql.replace(/--.*$/gm, "").replace(/'(?:[^']|'')*'/g, "''");
  const out = new Set<string>();
  for (const m of bare.matchAll(/\b(?:from|join|into|update)\s+["`]?([a-z_][a-z0-9_]*)["`]?/gi)) out.add(m[1].toLowerCase());
  return [...out].filter((t) => !["select", "set", "or", "excluded"].includes(t));
}

/** The table of `sql` that does not belong in `home`, if any (sqlite_*, pragma functions and CTE names are not tables of ours). */
export function misplacedTable(sql: string, home: Home): string | undefined {
  return tablesIn(sql).find((t) => {
    const h = homeOf(t);
    return h !== undefined && h !== home;
  });
}
