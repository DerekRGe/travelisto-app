# Releases

How the engine ships (decided 2026-12-15, `docs/decisions.md`): a bug fix ships as it is, in the maintainer's app at its next update and in the next release; a large feature, layout or design change merges behind a switch that is off on the deployed app, and a **release** turns its switches on. Self-hosters update to tags, not to `main`. Merging deploys nothing: this repository has no deploy, and the maintainer's app updates from `main` through a private copy ([deploy-pipeline.md](deploy-pipeline.md) section 7). The release version is `version` in `app/package.json`; the code reads it as `RELEASE_VERSION` (`app/src/shared/release.ts`). It is not the build id (`__APP_VERSION__`), which names the commit a build came from.

## Releases

A release is a version (`MAJOR.MINOR.PATCH`) that is `app/package.json`'s `version` and the git tag `vMAJOR.MINOR.PATCH` on the commit that set it. The app shows it: Settings → Help & account ends with "Version 1.2.0" (`RELEASE_VERSION`, `app/src/shared/release.ts`).

**Semantic versioning.**

| Part | Meaning |
|---|---|
| Major (`2.0.0`) | A change a self-hoster must act on beyond the usual update steps. |
| Minor (`1.2.0`) | Features turned on: every switch declared for release `1.2` is on from here (`app/src/shared/switches.ts`). |
| Patch (`1.2.1`) | Fixes only. No switch turns on. |

A switch is on when the deployed version's MAJOR.MINOR is at least the switch's `release`. Releasing is therefore bumping the version and deploying it.

**Cutting a release** (the maintainer decides when and what goes in), from `app/` on a clean, up-to-date `main`:

1. `npm run release -- 1.2.0 --dry-run` prints the notes and writes them to `app/.release/notes-v1.2.0.md`; nothing else changes. Add `--since <ref>` to start from a commit or tag other than the previous `v*` tag (with no tag yet, it starts from the beginning of the history).
2. `npm run release -- 1.2.0` does the same, then creates the branch `release/v1.2.0`, sets the version, and opens a pull request "Release v1.2.0" whose body is the notes. Nothing is ever pushed to `main`.
3. Merge that pull request. The merge deploys nothing. The release's switches turn on in a deployment when it runs the new version: the maintainer's app at its next update, a self-hosted copy when it takes the tag.
4. On `main`, pulled: `npm run release -- --publish` tags that pull request's commit on `main` `v1.2.0` and creates the GitHub release with the notes. Its "Turned on in this release" and "Migrations" sections are worked out again for the previous tag to that commit (a migration may have merged, or a tag been made, since the draft) and replace those in the pull request's body; the rest of the body, edits included, is kept. (`--dry-run` shows what it would do.)

**The notes** are drafted from the titles of the merged pull requests since the previous tag (which is why a title is a plain sentence: [CONTRIBUTING.md](../../CONTRIBUTING.md#names)), grouped Features / Fixes / Other by their `feature` and `fix` labels (a pull request with neither is Other), then the D1 migration files added since, then the switches this release turns on: those on at the new version and not at the previous tag's, by the same rule as `switchOn` (a patch turns none on; going from 1.1 to 1.3 lists the 1.2 switches too). The release pull request is labelled `fix`: it changes only the version. Read them before step 2's pull request merges and edit the body there if a line needs a better sentence.

**Updating a copy you host.** Pull the tag, not `main`: `git fetch --tags && git checkout v1.2.0`. Apply the release's migrations (the notes list them): `npm run db:migrate:remote` in `app/`. Then deploy (`npm run deploy`, [self-hosting.md](self-hosting.md)). The switches of that release are on once the new version runs; a patch release changes no switch. To skip a release, go to the next tag: migrations run in order, so none is missed.

## Feature switches

**Declaring one.** Add an entry to `SWITCHES` in `app/src/shared/switches.ts`: the name (lower case words joined by `-`), `release` (the `MAJOR.MINOR` it ships in, such as `1.2`) and `what` (a sentence for the operator, naming no trip). Then guard the feature with it:

- In a page or component: `const on = useSwitch("name")` (`app/src/lib/switches.ts`), showing the old way when it is off. `useSwitch` takes only a declared name, so a removed switch is a type error wherever it is still read.
- In the Worker: `await switchOnForTrip(c, "name")` (`app/worker/switches.ts`).

**When it is on.** Decided by one pure function, `switchOn(name, { release, tripEarly, preview })`:

| Where | State |
|---|---|
| The local preview (`npm run preview:local`: `devPanelAllowed`, `app/worker/dev.ts`) | On, every switch |
| A deployed app whose release is earlier than the switch's | Off |
| The same, for a trip a platform admin turned it on for early | On, for that trip only |
| A deployed app at the switch's release or later | On, everywhere |

The app gets the trip's states with the signed-in person: `GET /api/me` carries `switches` (name to on or off), decided in the Worker. Before that answer, or from a Worker that sends none, `useSwitch` is on only once the release is out.

**Turning one on early for one trip.** A platform admin opens Admin → Trips → the trip; "Features waiting for a release" lists each declared switch with a button to turn it on for that trip, or back off. A switch whose release is out has no button. The same from the command line, with the operator's token: `PUT /api/admin/trips/<trip id>/switches/<name>` with `{ "on": true }` or `{ "on": false }`; `GET /api/admin/trips/<trip id>/switches` lists them. Each change is a row in the shared table `trip_switches` (trip id, switch name, when, by which account id; migration 0104) and a line in the trip's recent admin changes. A row for a switch that is no longer declared is ignored; deleting a trip deletes its rows.

**Removing one.** A switch stays one release after the one it shipped in, then comes out with the old code path it guards: a `1.1` switch is removed before `1.3` (across a major, the new major's first release still keeps the previous major's switches, its second does not). `app/src/shared/switches.test.ts` fails on a switch past that point, saying "Switch <name> shipped in <release>; remove it and the code paths it guards (docs/hosting/releases.md)". Remove the entry, every `useSwitch("name")` and `switchOnForTrip(c, "name")` with the branch for "off", and any test of the off state.
