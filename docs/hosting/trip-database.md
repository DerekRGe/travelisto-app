# Trip database operations

Everything here is tested against local runtimes (workerd, Node). Point-in-time restore, real R2 backups and exports over 20 MB have not been run against a deployed Worker: check each of those the first time you use it.

Each trip's data lives in its own SQLite Durable Object, which `wrangler d1` cannot reach. The Worker has operator routes under `/api/admin/` (`app/worker/admin-trip-db.ts`) and `npm run trip-db` (`app/scripts/trip-db.ts`) is the command line for them. The shared database (the trips index, themes, logs) is still plain D1 and still uses `wrangler d1`.

## One-time setup

1. Choose a long random string and set it as a Worker secret, from `app/`: `npx wrangler secret put ADMIN_TOKEN --config wrangler.deploy.jsonc` (paste it at the prompt; it never goes in git, a file or a chat). Without it the command line cannot sign in.
2. Put the same value in your shell for the session: `export TRIP_ADMIN_TOKEN=...` (do not put it in a file inside a repository).
3. The command line needs no Cloudflare Access service token: sign-in is the app's own.
4. `--url` is any trip's address (every reachable hostname is a trip's): `npm run trip-db -- stats <tripId> --url https://<a trip hostname>`. The default is `http://localhost:5173`. Locally, `ADMIN_TOKEN` goes in `app/.dev.vars`, or pass `--as <email>`, which works against `http://localhost` only (`app/scripts/trip-db.ts`).

Who may call is one function, `platformAdmin` in `app/worker/admin-trip-db.ts`: the bearer `ADMIN_TOKEN`, or a signed-in account that holds the `platform.admin` grant (phase 2). An `ADMIN_EMAIL` list no longer decides anything.

## Inspect

```
npm run trip-db -- trips                       # ids and hostnames from the index
npm run trip-db -- version <tripId>            # applied and pending migrations
npm run trip-db -- stats <tripId>              # rows per table, database size
npm run trip-db -- query <tripId> --sql "SELECT id, title FROM backlog ORDER BY created_at DESC"
```

`query` runs one `SELECT`, `EXPLAIN` or read-only `PRAGMA`. Anything else is refused, and the statement also runs in a transaction that is always rolled back. At most 500 rows and about 200 kB come back (the answer says `truncated`). 30 queries a minute.

To look at a whole trip with ordinary tools, export it and open it: `sqlite3 trip.db < <tripId>-<timestamp>.sql`.

## Export, and restore from an export

```
npm run trip-db -- export <tripId> --out ~/trip-backups     # writes <tripId>-<yyyymmddThhmmss>.sql
npm run trip-db -- backup-all --out ~/trip-backups          # every trip in the index
```

An export contains personal data. The tool refuses to write inside a git repository (`--force` overrides) and `.gitignore` lists the file patterns, but keep exports outside the repository.

The file is plain SQL: a header (format, trip, time, schema version, row count per table), the `CREATE TABLE` statements, one `INSERT` per row on one line, then indexes and a footer `-- end: rows=N`. It is **one moment's snapshot**: while an export runs, writes to that trip wait (up to a minute) so the file cannot mix two moments. A file with no footer was cut short; the tool deletes it.

To restore a trip from an export, into an **empty** trip database:

1. If it is a new trip, add it to the index first (`npm run trips -- upsert ...`). The Worker will not touch a trip that is not in the index.
2. `npm run trip-db -- import <tripId> --file <export.sql>`. It refuses (409) if the trip holds data, checks the schema version, loads everything in one all-or-nothing operation and checks the row counts against the header. The trip's database answers nothing while an import is under way; if one is interrupted, run the import again.
3. Copy the trip's files (below), because files are not in the export.

To restore **over** a trip that has data you want to replace: there is no route for it on purpose. Restore to a new trip id and switch its hostname, or use point-in-time recovery.

**The people in an export.** Inside a trip's data a person is an account id (`user.id`); the name and the role live in the shared database (`trip_members`), which an export of the trip database does not contain. So the header carries one `-- roster:` line per person of the trip, member or former member: `{"id":..., "name":..., "role":"owner|traveler|follower", "left":true|false}`. No address is in it. A backup in R2 carries the same lines. Without them the ids in the file would mean nothing.

On import into a trip, the Worker reads those lines and gives every person who still has an account their **membership of that trip** back, with the name and role the export had (a former member stays a former member). The answer of the import route reports it: `people: { restored, already, reinvite }`. `reinvite` lists, by id and the name the export had, the people who cannot be restored: no account with that id exists in this deployment (an export from another deployment, or an account since deleted: an account cannot be recreated from an export, which has no address), or another member already has that display name. An owner invites them again; their words stay under the id and show under the name the export had until then. Restoring into the trip it was taken from changes no membership (`already`).

The schema version rule: an export loads into a database with the same migrations or newer ones (columns added later take their defaults); never into an older one or an unrelated one.

A trip database applies its pending migrations when it is next opened (`app/worker/trip-db/core.ts` calls `applyMigrations` in `migrate.ts`); `npm run trip-db -- version <tripId>` lists what is applied and what is pending. It is never migrated backwards. Rolling the Worker back leaves its migrations applied, so a rollback is supported only within the boundary in `docs/development/architecture.md` §10 (Rollback boundary): to any Worker built after migration 0061. Before that, roll forward.

## Restore to a point in time

The platform keeps 30 days of history for every Durable Object. This **replaces the trip's whole database** with its past state.

```
npm run trip-db -- bookmark <tripId> --time 2030-06-15T08:00:00Z      # prints a bookmark
npm run trip-db -- restore <tripId> --time 2030-06-15T08:00:00Z --confirm <tripId>
```

The answer includes the bookmark that undoes the restore. The database restarts into the restored state within a second. Not available in local development (the commands say so and exit with code 3). Take `backup-now` first.

## Daily backups in R2

`backups/<tripId>/<YYYY-MM-DD>.sql.gz` in your R2 bucket, written by the Worker's 5-minute timer, each a gzip of the export above.

```
npm run trip-db -- backups <tripId>                          # list
npm run trip-db -- backup-get <tripId> --date 2030-06-15 --out ~/trip-backups
npm run trip-db -- backup-now <tripId>                       # write today's now
```

Then `gunzip` it and treat it like an export.

- **Kept** 30 days. A trip's newest backup is never deleted, so a trip nobody has touched keeps its last one.
- **Pace:** at most one trip per 5-minute tick (288 a day), the trip whose last backup is oldest and not from today (UTC). A trip whose bookmark and people (names and roles, which the export's header lists) have not changed since its last backup is not written again (deployed only: local runtimes have no bookmark, so they back up daily). A failed trip is retried after an hour.
- **Cost, worst case:** a backup is about 4 + (size in MB) Durable Object calls, plus 2 R2 calls and 6 D1 queries. A 5 MB trip is about 12 subrequests, 20 MB about 27. The Free plan allows 50 subrequests per invocation and a busy tick already makes about 58, so on Free a trip may be skipped until a quieter tick (`d1Room`). Daily R2 writes are one object per trip. The size limit is 64 MB compressed (held in memory); a larger trip logs `backup.failed`.
- **During a delete**: from the moment a trip's delete is open, no backup of it is begun, by the timer or by `backup-now` (409 `trip_deleting`): the delete's export is the copy to keep. A backup begun just before the delete asks again once its file is written, and removes that file if a delete opened meanwhile (and, if the trip's data was already being removed, the trip's database its export opened again), so no deleted trip's database is left under `backups/` outside its export. An archived trip with no delete is still backed up.
- `BACKUPS=off` (a Worker variable) stops it. The `backups/` prefix is reachable only through the admin routes: the app's file routes are confined to `trips/<id>/` and `shared/`, and a test fails if another module touches the bucket.
- Logs: `backup.written` and `backup.failed` (cron), `admin.db_call` for every operator call. No SQL, row data or token is ever logged.

## Files: a second copy each day

With a second bucket bound as `FILES_COPY` (`<name>-files-copy`), the timer copies every trip's files, its database backups and the shared pictures there once a day, after the day's database backup (`app/worker/file-copies.ts`). Without it, files have no second copy.

- **Kept:** every file there now, and for 30 days a copy of each file deleted or replaced. A copy is named `<the file's key>@<its version>`, so a replaced file never overwrites the older copy.
- **What is held:** `npm run trip-db -- files-copies <id>`.
- **Put files back:** `npm run trip-db -- files-restore <id> --since YYYY-MM-DD` counts the files that went missing since that day; add `--confirm <id>` to put them back. It covers the trip's files and the shared pictures, takes each file as it last was, and never writes over a file that is there. It brings back files, not database rows: restore the database first if that was lost too. Files people deleted on purpose since that day come back as well; nothing in the app points to them.
- **An older version of a file that was replaced** is not put back by the command: take it from the copy bucket in the Cloudflare dashboard.
- **Many files missing at once** (five or more, and over half of a trip's files): no old copy is removed, and the log says `backup.files_held` every day. Restore them, or, if they were meant to go, `npm run trip-db -- files-release <id> --confirm <id>`. Either command covers the shared pictures too.
- **Pace and cost:** one trip a tick, up to 30 files (5 on the Free plan). The first copy of 1,400 files takes about four hours, or a day on the Free plan. Each day costs one list of both buckets per trip, and a read and a write per new file.
- The two bindings must name different buckets. If they name the same one, nothing is copied or removed, and the log says `backup.files_failed`.
- **Not covered:** both buckets are in one Cloudflare account, so losing the account loses both. For a copy elsewhere, see the bulk tool below.
- `BACKUPS=off` stops this too. Deleting a trip removes its copies; the delete's 30-day export is not copied. Logs: `backup.files_copied`, `backup.files_held`, `backup.files_failed`.

## Files are not in an export

Tickets, journal photos and published plan versions are in R2 under `trips/<tripId>/`, not in the database, not in the exports and not in the daily database backups. For the plan this means: the draft, the `plan_versions` rows (which list each version's file keys and sizes) and the change log ARE in the database and so in every export and backup, but the four files of each published version are not. A version's files are at the keys its `plan_versions.files` lists (`trips/<tripId>/plan/v<N>/a-<attempt>/{content,pages,private,family,source}.json`, one publish attempt's own folder), with a copy at the older fixed keys (`trips/<tripId>/plan/v<N>/<file>.json`) for an older Worker; versions published long ago have the fixed keys only, and their rows list those. Copy both when moving a trip's files. Unlisted `a-<attempt>` folders are attempts that failed and could not be removed: never served, safe to delete. Without a second copy, after losing the bucket the latest plan can be published again from the draft (a new number); older versions' files cannot be rebuilt. R2 itself has no point-in-time recovery. To copy a trip's files to another trip id or to disk (replace the placeholders; `wrangler r2 object` takes one key at a time, so list first):

```
npx wrangler r2 object get <your bucket>/trips/<fromId>/<key> --file <local path> --remote --config wrangler.deploy.jsonc
npx wrangler r2 object put <your bucket>/trips/<toId>/<key> --file <local path> --remote --config wrangler.deploy.jsonc
```

The key list comes from the database (`attachments.r2_key`, `journal_photos.r2_key`, `expense_receipts`, `resources.file_key`, and `document_files.file_key` for the trip's documents, one current version per document and language: a replaced version's object is deleted by the timer) or from the Cloudflare dashboard. The tables `documents` and `document_files` (migration 0092) are in every export and backup like the rest; their files, under `documents/<id>/`, are not. A bulk copy tool (rclone against R2's S3 API) is the practical way for many files; set it up with a read-only token. _Not built; not tried._

## Limits

- **Consistency:** exports are snapshots because writes wait; if the exporter dies the hold lapses after a minute and the late export call fails rather than return a mixed file. A write made during an export waits for it.
- **Size:** tested to about 20 MB in a local Durable Object (pages of about 1 MB, 40 rows of 500 kB). A row is at most 2 MB in a Durable Object. The import's request is streamed, not held in memory. Backups are capped at 64 MB compressed.
- **Not carried:** text containing a NUL byte is cut at the NUL (SQLite's `quote()`); the `AUTOINCREMENT` counters (`sqlite_sequence`) are not restored, so a new row takes `max(id)+1`; tables `WITHOUT ROWID` are refused (there are none).
- Deleting a trip: from the admin section only (below).

## Archive, delete, and restoring a deleted trip

_Tested in the Node harness (`app/worker/trip-life.test.ts`); not yet run on a deployed Worker._

**Archive.** A trip becomes archived 90 days after its last date (Admin, the trip's page, "After the trip": change the days, 0 to 3650, or leave empty for the default), or at once with "Archive now". Archived: its members still read everything; every write is refused with 409 `trip_archived` by one guard (`app/worker/trip-life-guard.ts`), except a person's own settings (`/api/me/prefs`, refused too once a delete is open), sign-in and out, error reports and feedback about the app; the app shows it read-only (`/api/me` says `archived`); booking emails are refused; the timer skips its tick; a file sent from the portal's setup form is refused (409 `trip_archived`); an invitation sent before the archive can still be accepted from the portal (the new member reads the trip; nothing is written to its database, so an invited name is not linked to its passport row) but not once a delete is open. "Restore" makes it active again, and the clock counts from the restore. **Restore is refused while a delete of the trip is open** (409 `trip_deleting`; the admin page shows no Restore button and says why). Routes: `POST /api/admin/trips/<id>/archive`, `/restore`, `PUT /archive-after {"days": n | null}`.

**Delete.** Only an archived trip, archived at least a minute ago (409 `archive_settling` before then: every server's trip cache must know it is archived before its export is taken), only a platform admin, only with the trip's name typed (`POST /api/admin/trips/<id>/delete {"confirm_name": "..."}`; 200 when done, 202 while it carries on). The first request opens the delete, a row in `trip_deletions` with `generation` 1. A second request, or the timer, carries the same delete on and never starts it again. The export goes under `archive/<id>/g<generation>/`. The stages, each logged as `trip.delete_stage`:

1. `export_db`: the database export (the format above, roster lines included), gzipped to `database-<attempt>.sql.gz`, read back and checked against its footer. The row's `db_key` names the one that counts.
2. `export_files`: every object under `trips/<id>/` copied to `files/<rest of the key>`, each checked by size.
3. `export_manifest`: `manifest-<attempt>.json`: the trip's index row (settings, theme, hostname, dates made and archived), counts, sizes, the generation and `database.key`. In one transaction the row's `manifest_key` names it and the trip leaves service (`life='deleting'`, its hostname answers 404).
4. `remove_files` (`trips/<id>/` and `backups/<id>/`, and their second copies), `remove_db` (the Durable Object's `destroy`), `remove_index` (memberships, invitations, the index row), `done`.

**The export is the one the row names.** Each worker that works on a delete holds a one-minute lease with its own random id (`lease_owner`). Its objects carry that id in their name. Only the lease holder can name its objects in `db_key` and `manifest_key`, move a stage or let the lease go. So the folder can hold a `database-*.sql.gz` or `manifest-*.json` that no row names: an attempt that lost its lease (a slow stage, logged `trip.delete_fenced`). It is never the export and goes with the folder. To find the export: `GET /api/admin/deletions` (each row has `db_key`, `manifest_key`, `export_prefix`), or `npx wrangler d1 execute <your database> --remote --config wrangler.deploy.jsonc --command "SELECT generation, export_prefix, db_key, manifest_key FROM trip_deletions WHERE trip_id='<id>'"`. A delete begun before 0088 has no `export_prefix` or `db_key`: its export is at `archive/<id>/database.sql.gz` and `archive/<id>/files/`, and its manifest is the one `manifest_key` names.

While a delete is open nothing more is written to the trip: a restore is refused; uploads and slow writes ask again after their body and their write, and one a delete overtook is refused (409 `trip_deleting`) and removed with the trip; the timer skips the trip; no backup is begun; its invitations cannot be accepted (409 `trip_deleting`). Once the trip's data is being removed, a late write that still landed (a file, or a write that opened the destroyed database again) is removed again by the request itself, logged `trip.late_write_refused` with `cleared: true`. Do not use the operator's file, import or query routes on a trip being deleted: they are not fenced.

A stage that fails stays where it was, with `last_error` (a code) in `trip_deletions`, logged `trip.delete_failed`; the next call or the 5-minute timer carries on. Nothing is removed before stage 3 has finished, so a failure leaves either the trip (archived, still read by its members, not restorable) or a complete export. 30 days after `done` the timer removes `archive/<id>/` (`purged`). The trip id can then be deleted again: generation 2, in `g2/`. `GET /api/admin/deletions` lists them. Afterwards, detach the trip's Custom Domain in the Cloudflare dashboard (the Worker holds no token to do it).

**Cancelling a delete.** There is no cancel; a delete that has begun runs to the end. To keep the trip, let it finish and restore it from its export (below). The only delete the Worker cancels is one a Worker from before migration 0088 left open while the trip was restored: the timer (or the next delete request) closes it as `done` with `cancelled_at` and `last_error='trip_restored'`, logged `trip.delete_stage` `cancelled`. Nothing was removed (it never got past the export), and its partial export goes at the next tick. Delete the trip again afterwards if that is still wanted.

**A delete that seems stuck.** Read its row (`GET /api/admin/deletions`, or the D1 query above with `stage, last_error, attempts, lease_until, lease_owner, updated_at`).
- `last_error` set and `attempts` rising: a stage keeps failing (`export_failed`, `verify_failed`, `copy_failed`, `remove_failed`, `too_large`). Fix the cause (R2 reachable, export under 64 MB compressed); the timer carries on by itself, or send the delete request again.
- `lease_until` in the future: a worker holds it, or held it and stopped (a timeout). Wait until `lease_until` has passed; the next call takes over. Do not clear `lease_until` or `lease_owner` by hand while a worker may be running: the lease is what keeps two workers apart.
- Never change `stage`, `generation`, `db_key` or `manifest_key` by hand, and never delete the row while it is open: the row is what refuses the restore. To stop the timer working on a delete, there is no switch; ask before inventing one.

**Rolling back past 0088.** A Worker from before 0088 ignores the new columns and runs its old, unfenced delete. Roll back only when no delete is open (`SELECT trip_id, stage FROM trip_deletions WHERE stage NOT IN ('done','purged')` is empty), and do not begin a delete until rolled forward: the older Worker writes its export to the old fixed keys and allows a restore during a delete again. A delete it began, carried on after rolling forward, is read as begun before 0088 (`docs/development/architecture.md` §10).

**Restoring a deleted trip from its export** (within the 30 days). Read the row's `manifest_key` (above), then copy the export off: `npx wrangler r2 object get <your bucket>/<manifest_key> --file manifest.json --remote --config wrangler.deploy.jsonc`, the same for the manifest's `database.key` (save it as `database.sql.gz`), and each file under the manifest's `files.prefix` (list them in the dashboard or from the manifest's counts). Then:

1. Add the trip to the index again with the manifest's `trip.hostname` and `settings` (`npm run trips -- upsert ...`), and attach its hostname again (`docs/hosting/trip-addresses.md`).
2. `gunzip database.sql.gz` and import it: `npm run trip-db -- import <id> --file database.sql`. The roster lines give every person who still has an account their membership back.
3. Put each file back under `trips/<id>/<rest of the key>` (`PUT /api/admin/trips/<id>/files/<key>`, or `wrangler r2 object put`).

_Not tried end to end on a deployed Worker._

## A trip's files and settings (operator routes)

With the same admin token as the routes above:

- `PUT /api/admin/trips/<id>/files/<key>` stores a file under the trip's prefix. It is create-only; `?replace=1` overwrites. Only the key shapes trip data references are accepted.
- `GET /api/admin/trips/<id>/files?prefix=` lists keys and sizes, a page at a time. `HEAD` on one key gives its size and type.
- `GET /api/admin/trips/<id>/settings` gives the trip's settings.

There is no delete route. A trip importer uses these.
