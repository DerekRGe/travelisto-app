# Configuration reference

Every setting the Worker reads, one row each. The list is `Env` in `app/worker/env.ts`; `npm run docs-drift` (from `app/`) fails when a setting there has no row here. The order to set them in, and the steps for each optional feature, are in [self-hosting.md](self-hosting.md). Values are never kept in git: a secret is set with `npx wrangler secret put NAME --config wrangler.deploy.jsonc` from `app/`, a variable in your configuration's `vars` (the git-ignored `app/wrangler.deploy.jsonc` that `WRANGLER_CONFIG` selects; the tracked `app/wrangler.jsonc` is the upstream maintainer's own) or in the dashboard.

`npm run setup` ([self-hosting.md](self-hosting.md)) sets the required ones for you: the bindings, `COOKIE_DOMAIN`, `PORTAL_HOST`, `SIGN_IN_FROM`, `PHOTO_RULE` and `D1_QUERY_LIMIT` (1000) in your configuration, and the secrets `BETTER_AUTH_SECRET`, `TRIAGE_TOKEN`, `ADMIN_TOKEN` and `LOG_ACTOR_KEY` (made at random), `RESEND_API_KEY` (asked) and `AGENT_TOKEN` (when you use the routine). The rest below are yours to add.

Kinds: **secret** (set with `wrangler secret put`), **var** (a plain value, not secret), **binding** (declared in the Wrangler configuration, `app/wrangler.example.jsonc` as the template), **dev** (local development only; never set on a deployed Worker).

## Bindings

| Name | Kind | What it does | Required | Default |
|---|---|---|---|---|
| `DB` | binding (D1) | The shared database: the trips index, accounts, logs, rate limits and caches | Required | none |
| `TRIP_DB` | binding (Durable Object) | One SQLite object per trip holding that trip's own data | Required | none |
| `ASSETS` | binding | The built app's static files | Required | none |
| `ROUTINE_WAKER` | binding (Durable Object) | Wakes the triage routine shortly after a write | Optional | Unbound: only the timer wakes the routine |
| `FILES` | binding (R2) | Private bucket for tickets and booking files; also the daily backups | Optional | Unbound: no file storage, no backups |
| `FILES_COPY` | binding (R2) | A second private bucket: a daily copy of every file and backup, and of deleted ones for 30 days ([trip-database.md](trip-database.md#files-a-second-copy-each-day)) | Optional | Unbound: files have no second copy |
| `AI` | binding (Workers AI) | Tap-to-translate (`POST /api/translate`) | Optional | Missing: the endpoint says translation is unavailable |
| `SEND_EMAIL` | binding | Email fallback for people whose push notifications do not reach a device | Optional | Unbound: no notification email |

## Sign-in and addresses

| Name | Kind | What it does | Required | Default |
|---|---|---|---|---|
| `BETTER_AUTH_SECRET` | secret | Signs the session cookie and hashes sign-in codes; at least 32 random characters | Required | Unset: sign-in answers 503 (except in local development) |
| `RESEND_API_KEY` | secret | Resend's API key, for the sign-in code and invitation emails | Required for sign-in | Unset: no mail is sent; sign-in says "couldn't send" |
| `SIGN_IN_FROM` | var | The From of the sign-in code and invitation emails; its domain must be verified in Resend | Required for sign-in | Unset: no From address |
| `COOKIE_DOMAIN` | var | Parent domain the session cookie is set for, so one sign-in covers the portal and every trip address under it | Optional | Unset: host-only cookies |
| `PORTAL_HOST` | var | The portal's hostname: it serves sign-in and the list of a person's trips, and is not a trip | Required for the portal | Unset: no portal |
| `APP_URL` | var | One address for the links in invites and notification emails | Optional | Unset: the address the trip is reached at |
| `HELP_URL` | var | A public sign-in help page, linked from the invitation | Optional | Unset: the invitation has no help line |
| `TURNSTILE_SITE_KEY` | secret | A Cloudflare Turnstile widget's public site key (the sign-in page shows it) | Optional | Unset: no sign-in check |
| `TURNSTILE_SECRET` | secret | The widget's secret key; the check is on only when both Turnstile values are set | Optional | Unset: no sign-in check |
| `RESERVED_LABELS` | secret or var | Comma-separated labels nobody may choose for a trip: the first label of every hostname already in use on the zone that is not a trip (an entry may also be a full hostname under the domain). The app cannot see the zone, so this list is yours to keep | Optional | Unset: only the fixed list and the deployment's own names are reserved |

## Operator and routine access

| Name | Kind | What it does | Required | Default |
|---|---|---|---|---|
| `TRIAGE_TOKEN` | secret | The operator's bearer token for every trip's `/api/triage/*` (the operator's own scripts); the routine never holds it | Required | none |
| `ADMIN_TOKEN` | secret | Bearer token of the operator command line (`npm run trip-db`, `npm run accounts`) for `/api/admin/` | Optional | Unset: that way in is closed; an account with the `platform.admin` grant still works |
| `AGENT_TOKEN` | secret | The platform agent token held by the routine's environment: reads the work queue and claims a run for one trip | Optional | Unset: the agent's way in is closed |
| `ASSISTANT` | var | Which AI runs the assistant: `claude`, `chatgpt` or `gemini`, or `none` for no assistant (no wake-up is sent, and each screen says what a trip owner or a traveler does by hand instead of promising an assistant's work; an `AGENT_TOKEN` still on the Worker still lets an earlier assistant in, to a queue that lists no trip, and every claim is refused). Where it is not `none`, a trip's owner can turn the assistant off for their own trip in Settings, This trip, or when making it (roadmap G.11): off means `none` for that trip alone. It decides the wake-up: a Claude Code routine is sent the request its API trigger expects; ChatGPT and Gemini have no web request that starts a run, so none is sent, the two settings below are not used, and their own schedule does the work ([why](../development/architecture.md#which-agent-can-run-the-assistant)). ChatGPT follows the same prompt and skills; that its schedule gets its key and lasts for days is still to be shown, and Gemini is untried ([how to set it up](../development/routine-prompt.md#on-chatgpt)) | Optional | `claude`, also when misspelt |
| `ROUTINE_FIRE_URL` | secret | The Claude Code routine's API trigger address, from the routine's API trigger on claude.ai. A write that gives a trip waiting work wakes it once that trip has been quiet for 2 minutes, and the 5-minute timer is the fallback; either way it is woken once for all trips, at most once per 15 minutes, backing off while fires lead to no run | Optional | Unset: automated triage runs only on the routine's own schedule |
| `ROUTINE_FIRE_TOKEN` | secret | The routine's API trigger token | Optional | Unset: as above |

## Features

| Name | Kind | What it does | Required | Default |
|---|---|---|---|---|
| `PHOTO_RULE` | var | Which place photos are stored: `open` (uploads and openly licensed photos) or `credited` (also photos found online, with credit, source page and date) | Optional | `open`, also when misspelt. Photos already stored keep showing whatever it says; the setting decides what is added |
| `GEOCODER` | var | `off` switches off the map search that puts a hand-added option on the map | Optional | On, using OpenStreetMap's public Nominatim |
| `GEOCODE_EVENT_ADDRESSES` | var | `on` lets the timer send an event's typed address to the map search | Optional | Off: an event's address stays in the trip |
| `GEOCODER_URL` | var | A Nominatim-compatible `https` endpoint (`<url>/search?format=jsonv2&q=...`, answers in WGS-84) used in place of the public one. A service that answers in GCJ-02 (a shifted datum) must not be set here | Optional | The public OpenStreetMap endpoint, used within its usage policy: at most one request a second across the deployment, a User-Agent with no personal data, every answer stored so a question is never asked twice, at most 4 requests a tick, and a pause of an hour after a 403, 429 or 5xx |
| `BACKUPS` | var | `off` stops the daily backup of every trip's database to R2 | Optional | On whenever the bucket is bound |
| `BOOKINGS_EMAIL` | secret | The deployment's base booking address; each trip's own is derived from it | Optional | Unset: booking email is off and the app says nothing about it |
| `EMAIL_AUTHSERV_IDS` | var | Authentication-Results server ids trusted as the receiving server's own, comma-separated | Optional | `mx.cloudflare.net` |
| `EMAIL_RECEIVED_BY` | var | Received `by` servers that are the receiving server's own hops, comma-separated | Optional | Cloudflare's |
| `EMAIL_AUTH_LIVE_VERIFIED` | var | `true` once the owner has checked that live booking emails pass the sender checks | Optional | Unset: emails are stored flagged for confirmation |
| `VAPID_PUBLIC_KEY` | secret | Web Push public key; all three VAPID values or none. `npx tsx scripts/vapid.ts` from `app/` prints a pair and writes nothing; never make a second pair, because a new public key cuts off every device that already said yes | Optional | Unset: notifications are off |
| `VAPID_PRIVATE_KEY` | secret | Web Push private key | Optional | Unset: notifications are off |
| `VAPID_SUBJECT` | secret or var | A `mailto:` or `https:` contact the push services can reach | Optional | Unset: notifications are off |
| `NOTIFY_FROM` | secret | The From address of the notification email fallback; needs the `SEND_EMAIL` binding | Optional | Unset: no notification email |
| `GITHUB_ISSUES_TOKEN` | secret | A fine-grained token limited to Issues on one repository, so feedback becomes issues | Optional | Unset: reports are kept and wait |
| `GITHUB_ISSUES_REPO` | secret or var | That repository as `owner/name` | Optional | Unset: reports are kept and wait |
| `UPSTREAM_REPO` | var | The engine's upstream repository as `owner/name`. A feedback issue filed in any other repository ends with a "Report this upstream" link to a prefilled engine-bug form there, carrying only the app version and the page's route pattern, never what the person typed. `off` removes the link | Optional | The public upstream repository (`DEFAULT_UPSTREAM_REPO` in `app/worker/upstream.ts`) |

## Logs and limits

| Name | Kind | What it does | Required | Default |
|---|---|---|---|---|
| `LOG_ACTOR_KEY` | secret | Key behind the pseudonymous `actor` id on log lines; rotating it starts new ids | Optional | Unset: lines carry no actor |
| `LOG_LEVEL` | var | `debug` also writes debug lines to Workers Logs | Optional | `info` |
| `D1_QUERY_LIMIT` | var | D1 queries one invocation may make; set 1000 on Workers Paid | Optional | 50 (Workers Free). Workers Paid does not change this setting: set 1000 yourself |

## Local development and previews only

Never set these on a deployed Worker.

| Name | Kind | What it does | Required | Default |
|---|---|---|---|---|
| `DEV_USER_EMAIL` | dev | The account signed in when a request names nobody; honoured only where `worker/dev.ts` allows | No | Unset |
| `DEV_PANEL` | dev | `1` turns on the developer panel (a chosen day and account); `npm run preview:local` sets it | No | Unset |
| `DEV_NO_OUTBOUND` | dev | `1` makes every call that would leave the Worker fail at once (the field guide, `npm run guide`) | No | Unset |
| `PREVIEW` | dev | `1` on pull-request preview versions only, passed by CI's upload and never in `wrangler.jsonc`; the Worker then refuses every change | No | Unset |

## Also in the Wrangler configuration

`app/wrangler.example.jsonc` carries more than bindings, and each is yours to change:

- `triggers.crons` runs a handler every 5 minutes: the triage timer that wakes the routine, sends waiting feedback, writes backups and takes the trip life steps. It counts toward the account's Workers usage.
- `ai` is bound with `remote: false`, so local development and tests stay offline.
- `observability.enabled` turns on Workers Logs (every line from `app/worker/log.ts`; Workers Free keeps 3 days, Paid 7).
- `preview_urls` is `false`: there are no pull-request previews.
- `placement.region` runs the Worker near the shared database.

## The routine's environment

These are not Worker settings. The Worker holds no image key and makes no image: they go in the routine's own environment (and, when you run the trip skills on your computer, in your shell), beside the video services' keys (`SCRAPECREATORS_API_KEY`, `SUPADATA_API_KEY`). An agent never handles the values.

- `PORTAL_URL`, `AGENT_TOKEN`: the routine's way in. The agent token reads the work queue on the portal host and claims a run for one trip.
- `ASSISTANT` (optional): the same name as the Worker's setting above. `chatgpt` makes `npm run translate-published` translate through the Codex command line (`codex exec`, signed in, with its shell, web and other tools off); unset or `claude`, through Claude Code. `gemini` is refused: that way is not built. `none` is refused too: name one with `--assistant`. `--assistant` on the command says it for one run.
- `GEMINI_API_KEY`: `npm run agent -- icon <prompt file>` (`app/scripts/icon.ts`) makes one image from Gemini for a trip icon candidate, about 3 US cents each, at most two a run (`.claude/skills/trip-look`). It is sent only in the `x-goog-api-key` header to `generativelanguage.googleapis.com`, and never printed, logged or written. Unset, the skill skips the icon and the trip keeps the seal tile. A 402 means the account's credits are used up.
- `GEMINI_IMAGE_MODEL` (optional): which Gemini image model. Unset: `gemini-3.1-flash-lite-image`.
- `IMAGE_PROVIDER` (optional): `gemini` or `openai`. Unset: whichever key is present, Gemini first. The named provider's key must be set, or the icon is skipped.
- `OPENAI_API_KEY`: the same command with `IMAGE_PROVIDER=openai`: one image from OpenAI's Image API (1024x1024, medium quality), sent only in the `Authorization` header. Neither key set: the skill skips the icon.
- `OPENAI_IMAGE_MODEL` (optional): which OpenAI image model. Unset: `gpt-image-2.6-flare`.

## GitHub Actions settings for the test review

These are not Worker settings either. They are your repository's Actions variables and secrets (Settings, Secrets and variables, Actions), read only by the [test review](../development/testing.md#the-second-opinion). The order to set them in: [self-hosting.md](self-hosting.md#the-test-review).

- `TEST_REVIEW_PROVIDER` (variable): `off`, `gemini` or `copilot`. Unset: `off`. Any other value fails the **Test review** status. It also turns on the monthly look for new models.
- `TEST_REVIEW_APPROVERS` (variable, optional): logins, apart by commas or spaces, whose label starts or waives a review. Unset: the repository's owner.
- `TEST_REVIEW_MAX` (variable, optional): paid reviews for one pull request. Unset, or not a number of one or two digits: 2.
- `TEST_REVIEW_DAILY` (variable, optional): how many paid reviews a day (UTC) may start by themselves, once a commit's checks are green, on an approver's own pull requests. Every paid review of the day counts. Unset, 0, or not a number of one to three digits: none, so each review needs a label.
- `GEMINI_API_KEY` (secret): the Google AI Studio key, for `gemini`. It is a separate copy from the routine environment's key of the same name, above.
- `COPILOT_GITHUB_TOKEN` (secret): a fine-grained token with Copilot Requests, for `copilot`.
