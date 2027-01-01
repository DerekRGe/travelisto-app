/**
 * The registry of operational log events (docs/logging.md). Shared by the worker (worker/log.ts), the app
 * (src/lib/log.ts), the service-worker scripts (public/sw-log.js) and the scripts (scripts/log.ts).
 *
 * Every log line names one of these events. An event declares the service that owns it, the level a direct
 * call uses, and the ONLY field keys it may carry, each with a type. There is no free-string type: a field is a
 * number, a boolean, an app id (a short slug), a host name, or one value from a closed list. TypeScript checks
 * event names and field keys at every call, the redactor (src/shared/log-core.ts) checks the values at run
 * time, and worker/log.contract.test.ts fails on an unregistered event, an undeclared key or an unused entry.
 *
 * To add an event: add it here, call the logger, nothing else. Changing this file, docs/logging.md and the
 * contract tests goes in one commit.
 */
import { LANGS } from "./api";
import { FILE_CATEGORIES } from "./file-keys";
import { NOTIFY_KINDS } from "./notify";

export const LOG_SERVICES = ["api", "cron", "email", "notify", "triage", "client", "sw", "script"] as const;
export type LogService = (typeof LOG_SERVICES)[number];
export const LOG_LEVELS = ["debug", "info", "warn", "error"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];
export const LOG_OUTCOMES = ["ok", "rejected", "failed", "skipped", "retry"] as const;
export type LogOutcome = (typeof LOG_OUTCOMES)[number];
export const LOG_ROLES = ["traveler", "family", "triage", "system"] as const;
export type LogRole = (typeof LOG_ROLES)[number];
/** The trip phase on the day of the line (src/lib/phase.ts names, without the plan's flight legs). */
export const LOG_PHASES = ["planning", "final-week", "trip", "after"] as const;
export type LogPhase = (typeof LOG_PHASES)[number];

/** `noun.verb` (or `noun.thing.verb`): lower case, digits and underscores, dot-separated, at least two parts. */
export const LOG_EVENT_NAME = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;

/** A field's type. No free strings: `id` is an app entity id or a code, never text a person typed. */
export type LogFieldType = "num" | "bool" | "id" | "host" | "hosts" | readonly string[];

/** "inherit": the line takes the service of the request, cron tick or email that caused it. */
export interface LogEventDef {
  service: LogService | "inherit";
  level: LogLevel;
  fields: Readonly<Record<string, LogFieldType>>;
  /** One line of what it means, for docs/logging.md readers. */
  doc: string;
}

/** Why a request was refused before (or instead of) its route. On the `api.request` line as `reason`. */
export const REJECT_REASONS = [
  "no_identity",
  "not_on_trip",
  "family_forbidden",
  "cross_origin",
  "bad_token",
  "preview_read_only",
  "rate_limited",
  "bad_idempotency_key",
  "idempotency_conflict",
  "not_admin",
  "account_lookup_failed",
  "app_outdated",
  "too_late",
  "log_budget",
  "wrong_trip",
  "trip_archived",
  "trip_deleting",
  "challenge_failed",
  "challenge_unavailable",
] as const;

/** Reads that fall back to an empty answer instead of failing the request. */
const READ_PARTS = ["spend_prompts", "prep", "presence", "stop_orders", "stop_outcomes", "stop_edits", "photo_requests", "photo_uploads", "item_owners", "journal_social", "weather", "fx_rates", "triage_stop_orders", "r2_queue", "meta", "catalog", "trips", "availability", "switches", "explore_added", "proposals", "user_prefs", "user_seen", "account_prefs"] as const;
/** Writes whose failure is reported but doesn't fail the request (or the cron step). */
const WRITE_PARTS = ["trip_life", "request_counts", "fx_rates", "fx_backfill", "write_receipt", "change_event", "triage_dirty", "event_purge", "push_bookkeeping", "notify_queue", "journal_translation", "log_retention", "run_writes", "profile_passport", "discover_tried", "timer_jobs"] as const;
/** The cron steps, one per job the 5-minute tick runs (worker/index.ts). */
export const CRON_STEPS = ["triage", "journal_uploads", "abandoned_emails", "fx", "weather", "purge", "journal_translations", "proposals", "plan_fixed_copies", "routine_waits", "timer", "geo_options", "geo_places", "notify", "feedback"] as const;
/** What an operator call on a trip's database did (worker/admin-trip-db.ts). */
export const ADMIN_ACTIONS = ["trips", "version", "stats", "export", "import", "query", "bookmark", "restore", "backups", "backup_get", "backup_now", "file_copies", "files_restore", "files_release", "settings", "files_list"] as const;
export type CronStep = (typeof CRON_STEPS)[number];
/** What a platform admin changed from the admin pages (worker/admin-trips.ts, roadmap U.5): one `admin.change` line and one `admin_changes` row each. */
export const ADMIN_CHANGES = ["trip_settings", "trip_theme", "member_role", "member_removed", "member_invited", "account_off", "account_on", "trip_archived", "trip_restored", "archive_after", "trip_delete", "switch_on", "switch_off"] as const;
export type AdminChange = (typeof ADMIN_CHANGES)[number];
/** Outbound calls, by what they are for (the host is logged too). */
const OUTBOUND_TARGETS = ["ecb_fx", "open_meteo", "routine_fire", "web_push", "link_preview", "map_link", "geocoder", "workers_ai", "send_email", "resend", "github", "turnstile"] as const;
/** Why a forwarded booking email was taken or refused (worker/email.ts, worker/email-auth.ts). */
export const EMAIL_DECISIONS = [
  "stored",
  "duplicate",
  "preview",
  "not_traveler",
  "too_large",
  "too_complex",
  "from_count",
  "from_not_mailbox",
  "sender_count",
  "sender_mismatch",
  "no_own_received",
  "no_trusted_results",
  "results_claimed_twice",
  "no_dmarc_pass",
  "from_not_traveler",
  "different_travelers",
  // No trip for the recipient (worker/booking-address.ts): the feature is off, the address has no token, the token is no trip's (or a rotated one), the trip cannot be served.
  "address_off",
  "address_missing",
  "address_unknown",
  "trip_unavailable",
  // The trip is archived (roadmap U.5c): read-only, no bookings.
  "trip_archived",
] as const;

/** Every line from a phone says whether it was online (src/lib/log.ts adds it). */
const ON = { online: "bool" } as const;

export const LOG_EVENTS = {
  // ---------- api: requests ----------
  "api.request": {
    service: "api",
    level: "info",
    fields: { reason: REJECT_REASONS, replay: "bool" },
    doc: "Exactly one per /api request, at completion: route pattern, status, duration, role, actor, outcome.",
  },
  "api.error": { service: "api", level: "error", fields: {}, doc: "A route threw: the request answered 500 with its request id." },
  "asset.request": {
    service: "api",
    level: "info",
    fields: { gate: ["not_found", "unauthorized", "not_on_list", "unavailable", "locked", "family_plan_missing"] },
    doc: "A page or file request the gate refused (successful static reads are not logged).",
  },
  "health.db_failed": { service: "api", level: "error", fields: {}, doc: "The health route could not read the shared database: it answered 503 with { ok: false } (roadmap A.3)." },
  "asset.account_lookup_failed": { service: "api", level: "error", fields: {}, doc: "The gate couldn't read the family list: answered 503." },
  "trip.settings_invalid": { service: "api", level: "error", fields: {}, doc: "A trip row's settings no longer pass the schema (src/shared/trip-settings.ts): that trip answers 503 until it is fixed." },
  "trip.theme_invalid": { service: "api", level: "warn", fields: {}, doc: "A trip row's stored theme no longer passes the schema (src/shared/theme.ts): the neutral default theme is served in its place." },
  "ratelimit.unavailable": { service: "inherit", level: "error", fields: {}, doc: "The rate-limit table failed; the request was allowed (fails open)." },
  "translate.fallback": { service: "inherit", level: "warn", fields: {}, doc: "Workers AI's main translation model failed; the fallback model ran." },
  "translate.failed": { service: "api", level: "warn", fields: { refused: "bool" }, doc: "Tap-to-translate failed (503) or would have changed a fact (422)." },
  "logs.received": {
    service: "api",
    level: "debug",
    fields: { accepted: "num", dropped: "num" },
    doc: "POST /api/logs: how many client lines were taken and how many failed the registry.",
  },

  // ---------- shared plumbing (inherit the service that caused them) ----------
  "db.read_degraded": { service: "inherit", level: "warn", fields: { part: READ_PARTS }, doc: "A read failed and the answer fell back to empty for that part." },
  "db.read_failed": { service: "inherit", level: "error", fields: { part: READ_PARTS }, doc: "A read failed and the error was passed on (the request fails)." },
  "db.batch_split": { service: "inherit", level: "warn", fields: { parts: "num" }, doc: "Reads sent as one call failed together and then worked one by one: the answer is whole but took more calls (worker/reads.ts)." },
  "db.write_failed": { service: "inherit", level: "error", fields: { part: WRITE_PARTS, count: "num" }, doc: "A side write failed; the main change stands." },
  "db.migration_failed": {
    service: "inherit",
    level: "error",
    fields: { applied: "num", pending: "num" },
    doc: "A trip database's migration failed: it stays at the last good file and every call to it answers with the error.",
  },
  "http.outbound": {
    service: "inherit",
    level: "info",
    fields: { host: "host", target: OUTBOUND_TARGETS, retry: "num" },
    doc: "One per outbound call (log.outbound): host, status, duration, outcome.",
  },
  "push.rejected": {
    service: "inherit",
    level: "warn",
    fields: { host: "host", reason: "id" },
    doc: "A push service refused a message (not a dead device): its own reason code, or `other`.",
  },
  "r2.delete_failed": { service: "inherit", level: "warn", fields: { count: "num", queued: "bool" }, doc: "R2 deletions that failed and were queued (or couldn't be queued) for retry." },
  "log.dropped": { service: "inherit", level: "warn", fields: { count: "num", cap: ["request", "day", "fields"] }, doc: "Durable log lines not kept because a cap was reached." },
  "log.persist_failed": { service: "inherit", level: "warn", fields: { lines: "num" }, doc: "The durable copy (log_lines, log_rollup) couldn't be written." },

  // ---------- operator ----------
  "admin.db_call": {
    service: "inherit",
    level: "info",
    fields: { trip: "id", action: ADMIN_ACTIONS, rows: "num", bytes: "num", count: "num" },
    doc: "One per operator call on a trip's database (inspect, export, import, query, restore, backups): which trip, what, and counts. Never the SQL, row data or the token.",
  },

  "admin.change": {
    service: "api",
    level: "info",
    fields: { action: ADMIN_CHANGES, trip: "id", target: "id", by: "id", count: "num" },
    doc: "A platform admin changed a trip or an account from the admin pages (also kept in admin_changes): what kind of change, which trip, which account it was about, and by: the admin's account id ('admin-token' for the command line). count: how many settings. Never a value, a name or an address.",
  },

  "admin.file_put": {
    service: "inherit",
    level: "info",
    fields: { trip: "id", category: FILE_CATEGORIES, bytes: "num", replaced: "bool" },
    doc: "The operator stored one file under a chosen key in a trip's files (the importer's tickets and journal photos): which trip, the kind of file and its size. Never the key, which can carry a file name.",
  },

  // ---------- the plan (worker/plan/) ----------
  "plan.published": {
    service: "api",
    level: "info",
    fields: { version: "num", pages: "num", days: "num", changes: "num", warnings: "num", bytes: "num" },
    doc: "A new version of the trip's plan was published: its number, what it holds and how many changes it carried. Never the summary text.",
  },
  "plan.publish_refused": {
    service: "api",
    level: "warn",
    fields: { reason: ["errors", "nothing_to_publish", "no_storage", "concurrent", "lease_lost", "triage_draft_changed"], errors: "num", warnings: "num" },
    doc: "A publish was refused, with nothing stored: the plan failed its checks (how many), had no changes, lacked file storage, lost its version number or its lease, or triage found work outside its run or the checked draft changed before it could publish.",
  },
  "plan.publish_failed": {
    service: "api",
    level: "error",
    fields: { step: ["build", "files", "record"] },
    doc: "A publish failed half-way: building the files, writing them to R2, or recording the version. No version row points at missing files.",
  },
  "plan.publish_retried": {
    service: "api",
    level: "info",
    fields: { version: "num" },
    doc: "A publish took the lease over from an attempt that failed or ran out of time, at once, and is publishing version `version`. The earlier attempt's files were in keys of its own (roadmap H.8): nothing of them is overwritten or served.",
  },
  "plan.publish_cleanup_failed": {
    service: "api",
    level: "warn",
    fields: { step: ["discard", "fixed_copy"], files: "num" },
    doc: "Tidying after a publish failed in R2, with the publish's own outcome unchanged: removing the files of an attempt that recorded no version (`discard`: they stay, unlisted and never served), or copying a recorded version's files to the fixed keys a Worker from before roadmap H.8 reads (`fixed_copy`: only a rolled-back Worker would miss them, and the tick's `plan_fixed_copies` step copies the newest version's).",
  },
  "plan.replace_refused": {
    service: "api",
    level: "warn",
    fields: { reason: ["draft_changed"], event: ["reset", "restore", "replace"] },
    doc: "A whole-draft replacement (a reset, a roll back, or PUT /plan/source sent with a generation) was refused with nothing stored, because the draft changed after it was read (roadmap H.8, audit A8): an edit made meanwhile is never erased.",
  },
  "plan.translation_stored": {
    service: "api",
    level: "info",
    fields: { version: "num", lang: LANGS, file: ["content", "pages", "private", "family"], bytes: "num" },
    doc: "A translated copy of a published plan file was stored beside its version (worker/plan/translated.ts): which version, language and file. Never the text.",
  },
  "plan.translation_refused": {
    service: "api",
    level: "warn",
    fields: { reason: ["stale_version", "too_large", "not_json", "mismatch", "family_contract"], lang: LANGS, file: ["content", "pages", "private", "family"] },
    doc: "The translator's file was refused with nothing stored: it was for a version that is not the current one, too large, not JSON, not the English file's shape and generatedAt, or a family file that breaks the family contract.",
  },
  "plan.write_failed": { service: "api", level: "error", fields: { part: ["row", "order", "source", "publish_state"] }, doc: "A plan write (a row, an order, the whole draft) failed in the database; nothing of it was stored. `publish_state` is the note of why a publish failed, which could not be saved (the publish's own failure is logged as plan.publish_failed)." },
  "plan.read_failed": { service: "api", level: "error", fields: { file: ["content", "pages", "private", "family", "source", "changes"] }, doc: "A published plan file (or a version's kept source) could not be read from R2, or a change-log line could not be put in words: the request answered 503 (or showed the line without its diff), never another plan." },
  "plan.restored": { service: "api", level: "info", fields: { version: "num", from: "num", discarded: "num" }, doc: "An owner rolled the plan back: version `version` was published from version `from`'s source, and `discarded` unpublished changes were thrown away to make room (kept in the change log, marked discarded)." },
  "plan.draft_reset": { service: "api", level: "info", fields: { version: "num", discarded: "num" }, doc: "An owner discarded the draft's unpublished changes: the draft is version `version`'s source again and no version was made." },
  "plan.draft_people_converted": { service: "api", level: "info", fields: { count: "num", ambiguous: "num", unmatched: "num" }, doc: "An owner converted a draft that still named people by display name: `count` person fields now hold account ids; `ambiguous` (two members share the name) and `unmatched` (nobody has it) names were left as written and returned to the owner, never logged." },

  // ---------- sign-in and accounts (worker/auth-instance.ts, worker/mail.ts) ----------
  "auth.send_failed": {
    service: "inherit",
    level: "warn",
    fields: { kind: ["code", "invitation"], status: "num" },
    doc: "The mail service refused or couldn't be reached for a sign-in code or an invitation (the person was told to try again). Never the address, code or link.",
  },
  "auth.code_capped": { service: "inherit", level: "info", fields: {}, doc: "A code request was over the per-address cap: answered like any other, nothing sent. Never the address." },
  "auth.challenge_refused": {
    service: "inherit",
    level: "info",
    fields: { why: ["missing", "invalid", "hostname", "unavailable", "misconfigured"] },
    doc: "A code request was refused by the sign-in check (Turnstile) before anything was written: no token, a token Cloudflare refused, one solved on another hostname, or Cloudflare could not answer (or refused our secret), which fails closed. Never the address, the token or the client address.",
  },
  "auth.library_error": { service: "inherit", level: "error", fields: {}, doc: "Better Auth reported an error (its own message is dropped: it can carry an address)." },
  "auth.invitation": { service: "api", level: "info", fields: { action: ["sent", "revoked", "accepted", "refused"] }, doc: "An invitation was sent, withdrawn, accepted or refused (expired, used, wrong account). Never the address or token." },
  "feedback.sent": { service: "api", level: "info", fields: { kind: ["problem", "idea"], area: ["portal", "admin", "trip"] }, doc: "Feedback about the app was received and kept (roadmap U.7). The kind and the area only: never the text, the page or the person." },
  "auth.member": { service: "api", level: "info", fields: { action: ["role_changed", "renamed", "claimed", "removed"] }, doc: "A member was renamed, or an owner changed a member's role or removed them." },
  "auth.grant": { service: "api", level: "info", fields: { action: ["granted", "revoked"], grant: ["trips.create", "platform.admin"] }, doc: "A platform admin granted or revoked an account grant." },

  // ---------- creating a trip (worker/trip-create.ts) ----------
  "trip.created": {
    service: "api",
    level: "info",
    fields: { status: ["live", "pending_address"], invited: "num", not_invited: "num", existing: "bool", themed: "bool" },
    doc: "A trip was made from the setup form (or the same account asked again for the address it already made): whether its address is live, how many people were invited and how many could not be. Never a name, an address or an email.",
  },
  "trip.create_refused": {
    service: "api",
    level: "info",
    fields: { reason: ["invalid", "address_taken", "address_reserved", "address_invalid", "limit_reached", "no_domain", "unknown_theme", "rate_limited"] },
    doc: "A trip was not made, and nothing was written: the form failed its checks, the address is not free, the account is at its limit of trips, the deployment has no domain to put trips under, or the look chosen is not in the gallery.",
  },
  "trip.create_failed": {
    service: "api",
    level: "error",
    fields: { step: ["database", "plan", "index", "address", "invitations"] },
    doc: "A step of making a trip failed: its database, its empty first plan, the index row (the first three leave nothing behind), the address (the trip stays, address pending) or the invitations (the trip stays, the people are listed as not invited).",
  },
  // ---------- the theme picker (roadmap 4.2, worker/themes.ts, worker/trip-routes.ts) ----------
  "gallery.art_uploaded": { service: "api", level: "info", fields: {}, doc: "A gallery creator stored a shared PNG artwork mask. Neither the image nor its filename is logged." },
  "trip.theme_changed": {
    service: "api",
    level: "info",
    fields: {},
    doc: "A trip's owner saved a new look for the trip from the theme picker. Nothing of the look is logged.",
  },
  "trip.theme_refused": {
    service: "api",
    level: "info",
    fields: { reason: ["invalid", "contrast"] },
    doc: "A trip owner's new look was refused by the theme schema: a value that is not allowed, or a pair of colours that is too hard to read. Nothing was written.",
  },
  // ---------- the trip's icon (roadmap 5.13, worker/trip-icon.ts) ----------
  "trip.icon_stored": {
    service: "inherit",
    level: "info",
    fields: { source: ["generated", "uploaded"] },
    doc: "An icon's three images were stored in the trip's files: a candidate from the routine's image model (it is not the trip's icon until the owner chooses it), or the owner's own upload. Neither the images nor the prompt are logged.",
  },
  "trip.icon_set": { service: "api", level: "info", fields: { source: ["generated", "uploaded"] }, doc: "A trip owner made a stored image the trip's icon: every icon size is served from it from the next request." },
  "trip.icon_cleared": { service: "api", level: "info", fields: {}, doc: "A trip owner removed the trip's own icon: the seal tile drawn from the look is served again." },
  "trip.icon_refused": {
    service: "inherit",
    level: "info",
    fields: { reason: ["not_png", "wrong_size", "too_large", "invalid", "not_found"] },
    doc: "An icon was refused before anything was written: an image that is not a PNG, not exactly its square size or over its cap, a body that is not valid, or an icon id with no stored images.",
  },
  "trip.icon_invalid": { service: "api", level: "warn", fields: {}, doc: "A trip row's icon pointer no longer passes the schema (src/shared/trip-icon.ts): the seal tile is served in its place." },
  "trip.icon_missing": { service: "api", level: "warn", fields: {}, doc: "The trip's icon points at an image its files no longer hold (or the bucket could not be read): the seal tile was served in its place." },
  // ---------- the trip's languages (roadmap 5.14, worker/trip-routes.ts) ----------
  "trip.languages_changed": {
    service: "api",
    level: "info",
    fields: { count: "num" },
    doc: "A trip's owner saved the languages the trip's app is offered in; count is how many. Which ones is not logged.",
  },
  // ---------- the trip's currencies (roadmap D.3, worker/trip-routes.ts) ----------
  "trip.currency_added": {
    service: "api",
    level: "info",
    fields: { count: "num" },
    doc: "A traveler added a currency to the trip, which is now offered to everyone on it; count is how many the trip has. Which one is not logged.",
  },
  "trip.currency_refused": {
    service: "api",
    level: "info",
    fields: { reason: ["invalid", "unknown_currency", "too_many", "no_rate", "rates_unavailable"] },
    doc: "A traveler's new currency was not added: not a currency code, the trip has as many as it may, the rate source publishes no daily rate for it, or the rate source could not be reached. Nothing was written.",
  },
  "availability.refused": {
    service: "api",
    level: "info",
    fields: { reason: ["hours_off", "not_owner", "not_on_trip"] },
    doc: "A write of unavailable hours was refused: the trip has them turned off, a traveler who is not an owner named someone else, or the person named is not a traveler on this trip. Nothing was written; no name, id or reason is logged.",
  },
  // ---------- a trip's life after it ends (roadmap U.5c, worker/trip-life.ts) ----------
  "trip.life_changed": {
    service: "inherit",
    level: "info",
    fields: { trip: "id", life: ["archived", "active"], by_timer: "bool" },
    doc: "A trip was archived (by the timer, its days after its last date having passed, or by a platform admin) or restored.",
  },
  "trip.delete_stage": {
    service: "inherit",
    level: "info",
    fields: { trip: "id", stage: ["export_db", "export_files", "export_manifest", "remove_files", "remove_db", "remove_index", "done", "purged", "cancelled"] },
    doc: "A trip's delete reached a stage: its export is written and checked stage by stage, then its files, database and index row go; purged: the timer removed the export it kept; cancelled: a delete begun before migration 0088 whose trip was restored meanwhile was closed, nothing removed (roadmap Q.2).",
  },
  "trip.delete_fenced": {
    service: "inherit",
    level: "info",
    fields: { trip: "id", stage: ["export_db", "export_files", "export_manifest", "remove_files", "remove_db", "remove_index", "done", "purged"] },
    doc: "A worker on a trip's delete found its lease was no longer its own (it expired and another took it, or the delete was closed) and stopped without writing (roadmap Q.2). Expected after a slow stage; the lease holder carries on.",
  },
  "trip.delete_failed": {
    service: "inherit",
    level: "error",
    fields: { trip: "id", stage: ["export_db", "export_files", "export_manifest", "remove_files", "remove_db", "remove_index", "done", "purged"], reason: ["export_failed", "verify_failed", "copy_failed", "remove_failed", "too_large"] },
    doc: "A stage of a trip's delete failed. The delete stays at that stage and the next call (the admin's or the timer's) carries on. Before the export is complete nothing is removed.",
  },
  "trip.late_write_refused": {
    service: "inherit",
    level: "info",
    fields: { trip: "id", reason: ["trip_archived", "trip_deleting", "trip_removing", "not_found"], cleared: "bool" },
    doc: "A write that began while its trip was open (a slow upload, a portal upload, a backup) found, asked again once written, that the trip had been archived or its delete had begun meanwhile, and was refused (roadmap Q.2, Q.17). cleared: the trip's data was already being removed, so its files and database were removed again.",
  },
  // ---------- the usage dashboard (roadmap U.5d, worker/usage.ts) ----------
  "usage.storage_counted": {
    service: "inherit",
    level: "debug",
    fields: { trip: "id", bytes: "num", count: "num" },
    doc: "The timer counted one trip's storage for the day: its database and files together (bytes) and how many files.",
  },
  "usage.storage_failed": {
    service: "inherit",
    level: "error",
    fields: { trip: "id" },
    doc: "A trip's daily storage count failed; it is tried again tomorrow.",
  },
  "trip.settings_changed": {
    service: "api",
    level: "info",
    fields: { count: "num" },
    doc: "A trip's owner changed the trip's name, dates, time zone, currency or languages (roadmap U.5a); count is how many of them. No value is logged.",
  },
  "trip.settings_refused": {
    service: "api",
    level: "info",
    fields: { reason: ["invalid", "languages", "currency_locked", "conflict", "assistant_unavailable", "owner_only"] },
    doc: "A trip owner's change of settings was refused: by the settings schema, because the trip holds money so its own currency is fixed (Q.3), or because the settings changed meanwhile. Nothing was written.",
  },
  "trip.languages_refused": {
    service: "api",
    level: "info",
    fields: {},
    doc: "A trip owner's choice of languages was refused: empty, a repeat, or a language with no interface catalogue. Nothing was written.",
  },
  // ---------- the trip's profile (roadmap 5.5, worker/trip-profile.ts) ----------
  "trip.profile_saved": {
    service: "api",
    level: "info",
    fields: { created: "bool" },
    doc: "A trip owner saved the trip's profile (created: the trip had none before). The answers are the owner's own words and are never logged.",
  },
  "trip.profile_refused": {
    service: "api",
    level: "info",
    fields: { reason: ["invalid"] },
    doc: "A trip owner's profile was refused by its schema. Nothing was written.",
  },
  // ---------- the trip's resources (roadmap 5.6, worker/resources.ts) ----------
  "trip.resource_added": {
    service: "api",
    level: "info",
    fields: { kind: ["link", "file"], count: "num" },
    doc: "A link or a file was given to the trip (count: how many, when the setup form added several). Its address, name and note are never logged.",
  },
  "trip.resource_removed": {
    service: "api",
    level: "info",
    fields: {},
    doc: "An owner removed a resource from the trip's list (soft: the row and its file stay).",
  },
  // ---------- the trip's documents (roadmap F.1, worker/documents.ts) ----------
  "trip.document_added": {
    service: "api",
    level: "info",
    fields: { lang: LANGS, languages: "num", audience: ["travelers", "named"] },
    doc: "A document was added with its first file (lang: that file's language; languages: how many titles; audience: for every traveler or for named people). Its titles and the file's name are never logged.",
  },
  "trip.document_file_stored": {
    service: "api",
    level: "info",
    fields: { lang: LANGS, version: "num" },
    doc: "A document's file in one language was added or replaced (version: the new one). A replaced object's deletion was queued in the same batch.",
  },
  "trip.document_changed": {
    service: "api",
    level: "info",
    fields: { languages: "num", audience: "bool", topic: "bool" },
    doc: "A document's titles (languages: in how many), who it is for, or its Prepare topic changed. What the titles say is never logged.",
  },
  "trip.documents_reordered": {
    service: "api",
    level: "info",
    fields: { count: "num" },
    doc: "An owner set the order of the trip's documents (count: how many).",
  },
  "trip.document_removed": {
    service: "api",
    level: "info",
    fields: {},
    doc: "An owner removed a document (soft: its row and files stay; nothing lists or serves it).",
  },
  "trip.document_refused": {
    service: "api",
    level: "info",
    fields: { reason: ["type", "not_pdf", "empty", "too_large", "length", "lang", "titles", "query", "audience"] },
    doc: "A document upload or change was refused before anything was stored (not_pdf: declared a PDF, its first bytes are not one). What was sent is never logged.",
  },
  "gallery.look_added": {
    service: "api",
    level: "info",
    fields: {},
    doc: "An account saved a look to the shared gallery. The name its person typed is shown to everyone who makes a trip, so it is never logged.",
  },
  "gallery.look_refused": {
    service: "api",
    level: "info",
    fields: { reason: ["not_allowed", "rate_limited", "name", "invalid", "too_many"] },
    doc: "A look was not added to the gallery: the account may not add, saved too many this hour or in all, or the name or the look failed its checks.",
  },
  "gallery.look_removed": {
    service: "api",
    level: "info",
    fields: {},
    doc: "A platform admin removed a look people had saved to the gallery. Trips that were given a copy keep it.",
  },

  "trip.address_retried": {
    service: "api",
    level: "info",
    fields: { status: ["live", "pending_address"] },
    doc: "An owner asked again for a trip's address to be attached: whether it is live now.",
  },

  // ---------- confirming a hand-attached hostname (worker/address-proof.ts, worker/trip-create.ts) ----------
  "trip.address_checked": {
    service: "api",
    level: "info",
    fields: { result: ["confirmed", "not_this_engine", "no_answer"] },
    doc: "The engine asked a new trip's hostname for its address proof: it came back right (confirmed), came back wrong or not at all from an app that is not this engine (not_this_engine), or the hostname gave no answer. Never the hostname.",
  },
  "trip.address_forced": {
    service: "api",
    level: "warn",
    fields: { trip: "id", by: "id" },
    doc: "A platform admin marked a trip's address as attached WITHOUT the engine's own check passing (the check may not work from inside Cloudflare). by: the admin's account id. Never the hostname.",
  },

  // ---------- the shared catalogue (worker/catalogue.ts) ----------
  "catalogue.write": {
    service: "inherit",
    level: "info",
    fields: { action: ["place_added", "place_updated", "place_deleted", "photo_added", "photo_uploaded", "photo_conflict", "photo_updated", "photo_removed", "seed"], count: "num" },
    doc: "A write to the shared place and photo catalogue: what kind and how many (a seed counts its entries). Never a name, a place or a photo's details.",
  },

  // ---------- a place's photo a traveler uploads (worker/place-photos.ts, roadmap O.9) ----------
  "place_photo.uploaded": {
    service: "inherit",
    level: "info",
    fields: { size: ["t", "m", "f"] },
    doc: "One size of a place's photo a traveler or owner uploaded was stored. Never the place, the photo's name or who.",
  },

  // ---------- journal ----------
  "journal.followup_failed": {
    service: "inherit",
    level: "error",
    fields: { step: ["publish_hook", "photo_followup", "upload_discard", "upload_sweep", "orphan_queue"], count: "num" },
    doc: "Work after a journal write (notify hook, photo bookkeeping, upload cleanup) failed.",
  },
  "journal.translation_failed": {
    service: "inherit",
    level: "warn",
    fields: { kind: ["post", "caption", "reply"], lang: LANGS, refused: "bool" },
    doc: "A journal text couldn't be machine-translated (kept for retry, or refused for changing a fact).",
  },
  "journal.translation_retry_failed": { service: "inherit", level: "error", fields: {}, doc: "The cron's journal translation retry pass failed." },

  // ---------- family, fx, weather ----------
  "fx.rates_unavailable": { service: "inherit", level: "warn", fields: {}, doc: "The ECB rates couldn't be fetched or read; an older rate is used." },
  "weather.refresh_failed": { service: "inherit", level: "warn", fields: {}, doc: "The Open-Meteo forecast refresh failed; the stored forecast stays." },
  "weather.climate_failed": { service: "inherit", level: "warn", fields: {}, doc: "Working out a trip's typical weather from the Open-Meteo archive failed; it is tried again after 30 minutes." },

  // ---------- cron ----------
  "cron.tick": {
    service: "cron",
    level: "info",
    fields: { steps: "num", worked: "num", failed: "num" },
    doc: "One per 5-minute tick: how many steps ran, did something, failed. The only line of a quiet tick.",
  },
  "cron.trip_failed": { service: "cron", level: "error", fields: {}, doc: "One trip's part of the tick could not run at all (its database is unreachable); the other trips' ticks still run." },
  "backup.written": { service: "cron", level: "info", fields: { trip: "id", rows: "num", bytes: "num", pruned: "num" }, doc: "One trip's database was exported to R2 (backups/<trip>/<date>.sql.gz); `pruned` older backups were deleted." },
  "backup.deferred": { service: "cron", level: "warn", fields: { queries: "num", limit: "num" }, doc: "The daily backup step was put off for the next tick because the tick's D1 query budget had no room (worker/d1-budget.ts); `queries` were counted against `limit`." },
  "cron.deferred": { service: "cron", level: "warn", fields: { n: "num", queries: "num", limit: "num" }, doc: "End of a tick that put work off for lack of D1 queries: n items (notifications, backups, map lookups) wait for the next tick; `queries` were counted against `limit`. Not written by a tick that put nothing off." },
  "backup.failed": { service: "cron", level: "error", fields: { trip: "id" }, doc: "A trip's daily backup failed; it is tried again within the hour." },
  "backup.files_copied": { service: "cron", level: "info", fields: { trip: "id", count: "num", bytes: "num", pruned: "num" }, doc: "A trip's files (or `shared`) all have their copy in the second bucket: `count` were copied in this tick, and `pruned` copies of files gone for 30 days were removed." },
  "backup.files_held": { service: "cron", level: "error", fields: { trip: "id", count: "num" }, doc: "More than half of a trip's files are gone: no old copy is removed until they are restored or released (docs/hosting/trip-database.md). `count` old copies are kept." },
  "backup.files_failed": { service: "cron", level: "error", fields: { trip: "id" }, doc: "A trip's files could not be compared with their copies, or copied; tried again after an hour." },
  "cron.step.start": { service: "cron", level: "debug", fields: { step: CRON_STEPS }, doc: "A cron step started (debug: kept out of production unless LOG_LEVEL=debug)." },
  "cron.step.finish": {
    service: "cron",
    level: "info",
    fields: { step: CRON_STEPS, n: "num", result: "id" },
    doc: "A cron step finished: n things done. info when it did something, debug when it had nothing to do, error when it failed.",
  },

  // ---------- email ----------
  "email.received": {
    service: "email",
    level: "info",
    fields: { decision: EMAIL_DECISIONS, files: "num", attachments: "num", flagged: "bool", authserv: "hosts", received_by: "hosts" },
    doc: "One per forwarded booking email: stored, duplicate or refused with the reason code. Never the address or body.",
  },
  "booking_address.rotated": { service: "api", level: "info", fields: {}, doc: "A trip owner replaced the trip's booking email address; the old one no longer works. Never the address or token." },
  "email.failed": { service: "email", level: "error", fields: {}, doc: "A booking email threw while being stored (Email Routing retries it)." },
  "email.abandoned_failed": { service: "inherit", level: "error", fields: { count: "num" }, doc: "Abandoned email ingests the cron couldn't finish." },

  // ---------- notify ----------
  "notify.send": {
    service: "notify",
    level: "info",
    fields: { kind: [...NOTIFY_KINDS, "test"], to: "num", sent: "num", push: "num", mailed: "num", skipped: "num", failed: "num" },
    doc: "One per notify() call that had recipients: counts by channel and skip.",
  },
  "notify.deferred": {
    service: "notify",
    level: "warn",
    fields: { n: "num", queries: "num", limit: "num" },
    doc: "A cron tick ran out of its D1 query budget: n notifications wait for the next tick (worker/d1-budget.ts).",
  },
  "notify.failed": {
    service: "notify",
    level: "error",
    fields: { stage: ["recipient", "send", "email", "invite", "test", "dispatch", "flush", "backlog_change", "acked_ideas", "journal_queue", "cron_step"], step: "id" },
    doc: "A notification step failed (never the recipient).",
  },

  // ---------- triage ----------
  "triage.fire": {
    service: "triage",
    level: "info",
    fields: { result: ["fired", "fire_failed", "wake_failed"], stuck: "bool" },
    doc: "The cron or a write's wake-up (worker/routine-waker.ts) started, or failed to start, the cloud triage routine; wake_failed: a write could not set the wake-up, or the wake-up itself failed (the cron still runs).",
  },
  "timer.done": {
    service: "cron",
    level: "info",
    fields: { job: ["proposals", "bookings", "stops"], n: "num", published: "bool" },
    doc: "The Worker's own timer did a fixed-rule job the routine would otherwise do (worker/timer.ts): n proposals closed, bookings lined up with the plan or days folded in, and whether it published the plan. Counts only: never an idea's words, a booking or a stop.",
  },
  "timer.skipped": {
    service: "cron",
    level: "info",
    fields: { reason: ["locked", "draft_unpublished", "no_storage", "changed"] },
    doc: "The timer left a trip's waiting work for the routine or a later tick: a run holds the trip's lock, the draft holds someone else's unpublished work, file storage is not set up, or what it read changed before it could store its work (a booking cancelled, a stop edit undone, a proposal's outcome corrected, the draft moved): nothing of that work was stored.",
  },
  "agent.run_claimed": { service: "triage", level: "info", fields: {}, doc: "The routine claimed a run for one trip (POST /api/agent/runs): it holds that trip's lock and a run token for it alone." },
  "agent.report": {
    service: "triage",
    level: "info",
    fields: { kind: ["problem", "idea"], outcome: ["kept", "duplicate", "run_limit", "no_run", "too_old"] },
    doc: "A routine run filed a report about the engine (POST /api/agent/runs/:run/reports): kept (it becomes a GitHub issue), the same title from the same run again (duplicate), or refused (run_limit: the run has filed its share; no_run: no such run; too_old: the run began too long ago). The kind and the outcome only: never the title, the text, the run or the trip.",
  },
  "video.credits_spent": { service: "triage", level: "info", fields: { service: ["scrapecreators", "supadata"], credits: "num" }, doc: "A run spent a video service's credits for one trip (recorded in that trip's video_credits); the services' accounts are shared by every trip." },
  "discover.reported": { service: "triage", level: "info", fields: { looked: "num", added: "num" }, doc: "A run reported what it read on the trip's sites to search and how many options it added from them (worker/discovery.ts). Counts only: never an address, a page or an option's name." },
  "discover.refused": { service: "triage", level: "info", fields: { reason: ["unknown_source", "wrong_site", "kind_not_wanted", "duplicate", "outside_dates", "source_cap", "run_cap", "not_an_option", "invalid_row", "page_cap", "changed"] }, doc: "A run's report of found options was refused by a rule (the first one that failed; changed: the plan or the sites kept changing under it): nothing was recorded and no option was added, and the answer says which option and why." },
  "agent.run_refused": { service: "triage", level: "warn", fields: { reason: ["locked", "not_live", "claim_failed", "release_failed", "assistant_off"] }, doc: "A claim was refused: another run holds the trip, no live trip has that id, no assistant runs for it (assistant_off: the copy has none, or its owner turned it off), or a step after taking the lock failed (claim_failed: the lock was let go again; release_failed: that let-go failed too, so the lock waits out its hour)." },

  // ---------- client (src/lib/log.ts → POST /api/logs) ----------
  "client.uncaught": { service: "client", level: "error", fields: { ...ON, source: ["error", "rejection"] }, doc: "window.onerror or an unhandled promise rejection (deduplicated, capped per session)." },
  "client.route_error": { service: "client", level: "error", fields: { ...ON, chunk: "bool", status: "num" }, doc: "The route error boundary showed the error page." },
  "client.chunk_failed": { service: "client", level: "error", fields: { ...ON }, doc: "A lazy chunk failed to load (vite:preloadError)." },
  "client.write_refused": { service: "client", level: "warn", fields: { ...ON, kind: "id", status: "num" }, doc: "The server refused a queued write for good; it was rolled back." },
  "client.write_failed": { service: "client", level: "warn", fields: { ...ON, kind: "id", status: "num", reason: ["failed", "late", "error"], tries: "num" }, doc: "A queued write was set aside in the \"couldn't be sent\" list (kept on the phone, Retry or Discard): it kept failing, arrived too late, or the app couldn't send it." },
  "client.write_held": { service: "client", level: "warn", fields: { ...ON, kind: "id", reason: ["unknown_kind", "newer_version"] }, doc: "A queued write this app version can't send (a kind it doesn't know, or a newer payload version) was kept in the queue as \"needs an update\"; the writes behind it go on." },
  "client.spend_refused": { service: "client", level: "warn", fields: { ...ON, status: "num", conflict: "bool" }, doc: "The server refused a spend (offline outbox or direct)." },
  "client.journal_refused": { service: "client", level: "warn", fields: { ...ON, status: "num", photo: "bool" }, doc: "The server refused a queued journal post or photo for good." },
  "client.journal_retry": { service: "client", level: "warn", fields: { ...ON, state: ["server", "storage", "signin", "forbidden", "preview", "archived"] }, doc: "The journal queue stopped on a problem that isn't the connection (server, storage, sign-in, refused account, preview, archived trip). Offline is normal and not logged." },
  "client.storage_failed": {
    service: "client",
    level: "warn",
    fields: { ...ON, store: ["writes", "outbox", "journal"], op: ["read", "write", "tidy", "reopen", "migrate"] },
    doc: "This phone's IndexedDB failed for a queue.",
  },
  "client.offline_cache_full": { service: "client", level: "warn", fields: { ...ON, count: "num" }, doc: "Save for offline is close to the photo cache's entry limit." },
  "client.sw_register_failed": { service: "client", level: "error", fields: { ...ON }, doc: "No service worker registered after start-up (offline won't work on this device)." },

  // ---------- service worker (public/sw-log.js) ----------
  "sw.push_failed": { service: "sw", level: "error", fields: { ...ON }, doc: "A push arrived but the notification couldn't be shown." },
  "sw.notification_click_failed": { service: "sw", level: "error", fields: { ...ON }, doc: "Tapping a notification couldn't open the app." },
  "sw.share_failed": { service: "sw", level: "warn", fields: { ...ON }, doc: "A share into the app couldn't be read." },
  "sw.content_migrate_failed": { service: "sw", level: "warn", fields: { ...ON }, doc: "Moving the old offline plan cache failed (retried at the next start)." },

  // ---------- scripts (scripts/log.ts) ----------
  "script.api_failed": { service: "script", level: "warn", fields: { command: "id" }, doc: "A script's call to the triage API failed (status on the line)." },

  // ---------- issue delivery: feedback and routine reports (worker/github-issues.ts, roadmap Q.7) ----------
  "feedback.delivery": {
    service: "api",
    level: "info",
    fields: { source: ["feedback", "routine"], outcome: ["created", "adopted", "refused", "uncertain", "look_failed", "too_soon", "claim_lost"], reconciled: "bool" },
    doc: "One attempt to give a kept report its GitHub issue. `source`: the app's feedback or a routine run's report about the engine. `outcome`: `created` (a new issue), `adopted` (an earlier attempt's issue was found by the report's marker), `refused` (GitHub answered no, nothing made), `uncertain` (no clear answer: the issue may exist and the next attempt looks first), `look_failed` (the look for an earlier issue failed, so none was made), `too_soon` (an earlier attempt is too recent to make another), `claim_lost` (another worker held the report when this one finished). `reconciled`: whether the look for an earlier issue ran. Never the text, the report's id or the person.",
  },
} as const satisfies Record<string, LogEventDef>;

export type LogEventName = keyof typeof LOG_EVENTS;
/** Events a phone may send to POST /api/logs. */
export type ClientLogEvent = { [K in LogEventName]: (typeof LOG_EVENTS)[K]["service"] extends "client" | "sw" ? K : never }[LogEventName];

type ValueOf<T extends LogFieldType> = T extends "num" ? number : T extends "bool" ? boolean : T extends "hosts" ? readonly string[] : T extends readonly (infer U)[] ? U : string;
/** The fields an event may carry, typed from the registry. */
export type LogFields<E extends LogEventName> = { -readonly [K in keyof (typeof LOG_EVENTS)[E]["fields"]]?: (typeof LOG_EVENTS)[E]["fields"][K] extends LogFieldType ? ValueOf<(typeof LOG_EVENTS)[E]["fields"][K]> : never };
