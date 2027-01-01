# Hosting your own copy

For someone who has never seen this repository. It takes you from nothing to a running app that you and the people you invite can sign in to, and says how to update it. Every setting named here has a row in [configuration.md](configuration.md): this guide says which to set and in what order, the table says what each does.

The app is one Cloudflare Worker with its database and file storage, plus emailed sign-in codes. You own all of it. Nothing is sent to the project's maintainer, except the optional "Report this upstream" link (see [Feedback as GitHub issues](#feedback-as-github-issues)), which a person has to click.

If a step here is wrong, [open an issue](../../CONTRIBUTING.md#reporting-a-problem).

## What you need

| Need | Cost | Why |
|---|---|---|
| A [Cloudflare](https://www.cloudflare.com) account on **Workers Paid** | US$5 a month, plus usage above the included 10 million requests and 30 million CPU milliseconds a month (checked on Cloudflare's pricing page, 2026-12-16; check it again) | Hosts the Worker, the database (D1), the per-trip storage (Durable Objects) and file storage (R2). The free plan's 10 ms CPU limit per request is too small for this app: itinerary pages failed on it. A few travelers stay well inside the included usage. |
| A **domain** whose DNS is on that Cloudflare account | About US$10 a year, from any registrar or Cloudflare | The app is reached at hostnames you attach to the Worker, and the session cookie needs a parent domain. There is no workers.dev address. |
| A [Resend](https://resend.com) account | Free for 3,000 emails a month and 100 a day (checked 2026-12-16) | Sends the sign-in codes and invitations. You verify a sending domain in it. |
| A computer with Node.js and Git | Free | Runs the setup commands. Use the Node version in `app/.nvmrc`. |
| Optional: a subscription for an AI assistant, such as [Claude](https://claude.com) | Your own plan | Runs the assistant that triages ideas and drafts plans. Claude works, with a wake-up. ChatGPT runs on a schedule only, and the trip skills there are still being shown. Gemini is untried. The app works without one. |
| Optional: a Gemini or OpenAI API key | A few US cents per image | Makes a trip's icon. |
| Optional: a GitHub account | Free | Receives "Send feedback" reports as issues. |

Nothing else is needed: no server, no payment processor, no analytics account.

## The short way: `npm run setup`

Three things first. Setup cannot do them for you, and it stops or leaves sign-in unfinished without them:

1. **Switch R2 on** for your Cloudflare account, once (dashboard, Storage & databases, R2, Overview: it takes you through a checkout; a small copy stays in the free amounts).
2. **Verify a sending domain in Resend** and make an API key limited to sending ([step 6](#6-email-resend)). Resend shows the key once: keep it in your password manager.
3. **Get the code** ([step 1](#1-fork-and-get-the-code-at-a-release)).

Then from `app/`:

```
npm run setup
```

It checks the Node version, signs you in to Cloudflare (`wrangler login`) when you are not, and asks only what it cannot guess:

- a short name for this copy (default `travelisto`), which names the Worker, `<name>-db`, `<name>-files` and `<name>-files-copy`;
- where most of your travelers are, for the database (`weur`, `eeur`, `enam`, `wnam`, `apac` or `oc`);
- the portal's hostname, for example `trips.example.com`;
- the parent domain the sign-in covers (default: the portal's hostname without its first label);
- the sender of the sign-in emails (default `Travelisto <signin@mail.example.com>`): it must be on the domain you verified in Resend, so type yours if that is a different one;
- your email address and name, as the first owner;
- the photo rule (`open` or `credited`, see [configuration.md](configuration.md));
- which AI assistant you will run, if any: `no` (the default), `claude`, `chatgpt` or `gemini` (untried). The flag is `--assistant`;
- your Resend API key, typed hidden. Press Enter to set it later.

Then it creates the D1 database and the R2 bucket, writes your git-ignored `app/wrangler.deploy.jsonc`, applies the migrations, deploys, sets the secrets, and makes your account with the rights to run the platform and make trips. The questions all come at the start; the rest takes about five minutes and needs nothing from you.

- The secrets that should be random (`BETTER_AUTH_SECRET`, `TRIAGE_TOKEN`, `ADMIN_TOKEN`, `LOG_ACTOR_KEY`, and `AGENT_TOKEN` when you choose an assistant) are made for you and never shown.
- Your copy of the operator tokens goes to the git-ignored `app/.triage.env`, readable by you only.
- Tokens are never shared between two deployments. Running setup from the same clone for a second copy (another account or name) makes fresh tokens and sets the first copy's aside in `app/.setup/operator/` until you run setup for that one again.
- Your answers (never a secret) are kept in the git-ignored `app/.setup/state.json`.

It is safe to run again: each step looks at what exists and skips it. After a failure (R2 not switched on yet, a check that stopped the deploy), fix the cause and run it again. It refuses to write the tracked `wrangler.jsonc`, which is the upstream maintainer's own configuration, and it refuses a name that starts with `trip-engine`, which is the maintainer's own prefix.

Without questions, for a script: `npm run setup -- --yes --portal-host trips.example.com --owner-email you@example.com` with `RESEND_API_KEY` in the environment, or `--config answers.json` (the answer names, no secrets). Every flag and its environment variable: `npm run setup -- --help`.

At the end it prints what it cannot do for you:

1. Attach the portal's hostname as a Custom Domain ([step 5](#5-give-it-an-address)).
2. Verify your sending domain in Resend, if you have not yet ([step 6](#6-email-resend)).
3. Sign in at the portal with the emailed code and make your first trip. The trip has an address of its own, which you attach the same way ([trip-addresses.md](trip-addresses.md)).

The steps below are what it does, for reference and for doing any of it by hand.

**The "Deploy to Cloudflare" button** is not offered. It deploys only a public repository whose app is self-contained in one folder, it would use the maintainer's tracked configuration, it would ask for the local development values in `.dev.vars.example` as if they were secrets, and it attaches no hostname and makes no first account. `npm run setup` does all of that from your clone.

## 1. Fork, and get the code at a release

Fork the repository on GitHub first (Fork, at the top of its page). Your fork is your copy on GitHub: it holds any change of your own, and it is how you send a fix back. You deploy it from your own computer with `npm run setup` (deploying a fork from GitHub Actions is not a supported path: [deploy-pipeline.md](deploy-pipeline.md)). Then:

```
git clone <your fork's address> trips
cd trips
git remote add upstream https://github.com/DerekRGe/travelisto-app.git
git fetch upstream --tags
git checkout v1.0.0        # the first release; take the newest one there is
cd app
npm ci
```

Use the Node version in `app/.nvmrc` (`nvm use`, or the same version from nodejs.org). Host a tag, not `main`: `git tag --list 'v*'` lists the releases you have fetched. Git says you are in a "detached HEAD" state after the checkout; that is expected.

The `upstream` remote is how releases reach you. GitHub's "Sync fork" button brings over the original's `main` branch but not its release tags, and you run tags, so fetch them from `upstream`. A plain clone of the original works too, without the GitHub copy: fetch its tags the same way.

## 2. Log in to Cloudflare and make your configuration

```
npx wrangler login
cp wrangler.example.jsonc wrangler.deploy.jsonc
```

`wrangler.deploy.jsonc` is yours. It is git-ignored, and nothing of your deployment is ever written to a tracked file. Never edit the tracked `wrangler.jsonc`: it belongs to the upstream maintainer's own deployment. `npm run deployment-neutral` (part of `npm test`) fails on an account id, a literal domain or portal host in a tracked configuration, a route, or a personal mailbox in code. To make it check your own domain too, list it in the environment, not in git: `DEPLOYMENT_NEUTRAL_WORDS=example.org npm run deployment-neutral`.

Every command below that touches Cloudflare runs with `WRANGLER_CONFIG=wrangler.deploy.jsonc`, a path from `app/`, so that your file is the one used. Write it before each command, or `export` it for the session:

```
export WRANGLER_CONFIG=wrangler.deploy.jsonc
```

`npm run build`, `npm run bundle`, `npm run deploy` and the `db:migrate:*` scripts all read it. The build writes the deployable configuration that `wrangler deploy` follows. The migration scripts reach the database by its binding (`DB`), so a different database name needs no code change.

In your copy, change:

- `name`: your Worker's name, for example `my-trips-app`.
- `d1_databases[0].database_name` and both `bucket_name`s in `r2_buckets`: names you choose (step 3 creates them). The second bucket holds a daily copy of your files; leave its entry out to go without.
- `placement.region`: the region nearest your database, for example `aws:eu-west-1` (Europe) or `aws:us-east-1`. The Worker reads the database several times per request, so this matters.

Leave `workers_dev` as `false` and add no `routes`: hostnames are attached by hand (step 5). Leave the `triggers.crons` entry, which runs the five-minute timer that sends backups, reminders and the routine's wake-up; it counts toward the account's Workers usage.

## 3. Create the database and the buckets

```
npx wrangler d1 create my-trips-db --config wrangler.deploy.jsonc
npx wrangler r2 bucket create my-trips-files --config wrangler.deploy.jsonc
npx wrangler r2 bucket create my-trips-files-copy --config wrangler.deploy.jsonc
```

Use the names you put in the file. `d1 create` prints a `database_id`: put it in `wrangler.deploy.jsonc`. It is not a secret, but it stays out of git. R2 has to be switched on for the account first (Cloudflare dashboard, R2). It asks for a payment method, and the free amounts cover a small deployment.

## 4. Build, migrate, deploy

From `app/`, with `WRANGLER_CONFIG` set:

```
npm run db:migrate:remote
npm run deploy
```

`db:migrate:remote` creates the database's tables. `deploy` builds the app (it runs the type check, the lint and the unit tests first, a few minutes), then uploads the Worker. When it finishes, the Worker exists. It has no address yet and cannot send mail.

If `deploy` stops on one of its checks, you have not broken your copy: read the message, fix the cause, and run it again. `npm run setup -- --skip-checks` builds without the lint and the unit tests and deploys, for when you know why one of them fails and accept it. The type check still runs.

## 5. Give it an address

The app has a **portal** (sign-in and the list of a person's trips) and one hostname **per trip**. Pick a portal hostname under your domain, for example `trips.example.com`. For each hostname, in the Cloudflare dashboard: Workers & Pages, your Worker, Settings, Domains & Routes, Add, **Custom domain**. A trip's hostname is attached the same way when you create the trip ([trip-addresses.md](trip-addresses.md) has the steps and the check). Wildcards are not used. Cloudflare makes the DNS record and the certificate itself, also for a name several levels down (`trips.test.example.com`). Choose a hostname nothing uses: Cloudflare refuses one that already has a CNAME record, and that record may be another of your sites. Remove it only when you mean to move that site away.

For the first minute or two the browser may show a certificate error ("unsupported protocol", `ERR_SSL_VERSION_OR_CIPHER_MISMATCH`): the certificate is still being issued. Wait and reload.

Then set these variables in your `wrangler.deploy.jsonc` under `vars`:

```jsonc
"vars": {
  "COOKIE_DOMAIN": "example.com",
  "PORTAL_HOST": "trips.example.com",
  "SIGN_IN_FROM": "Trips <signin@mail.example.com>",
  "PHOTO_RULE": "open"
}
```

`COOKIE_DOMAIN` is the parent domain, so one sign-in covers the portal and every trip under it. Every trip hostname you want covered must be under it. A trip on another domain still works, with a host-only cookie of its own. `SIGN_IN_FROM` is the sender of the sign-in emails, on a domain you verify in step 6. [configuration.md](configuration.md) lists the rest. Deploy again after changing `vars`.

## 6. Email: Resend

1. In Resend, add and verify a sending domain, preferably a subdomain such as `mail.example.com`. **Sign in to Cloudflare** on the domain's page adds the DNS records for you; or add the ones it shows (SPF, DKIM) to your Cloudflare zone by hand. Wait until it says verified: usually minutes, at most 72 hours.
2. Create an API key with **Sending access**, limited to that domain.
3. The `From` in `SIGN_IN_FROM` must be an address on that verified domain.

## 7. Secrets

A secret is set with `npx wrangler secret put NAME --config wrangler.deploy.jsonc`. It asks for the value, so the value is never in your shell history or a file. Set these:

| Secret | Value |
|---|---|
| `BETTER_AUTH_SECRET` | At least 32 random characters: `openssl rand -base64 48 \| npx wrangler secret put BETTER_AUTH_SECRET --config wrangler.deploy.jsonc`. Rotating it signs everyone out. Without it sign-in answers 503. |
| `RESEND_API_KEY` | The key from step 6. Without it nothing is emailed and the sign-in page says "couldn't send". |
| `TRIAGE_TOKEN` | A long random string, the operator's own access to every trip |
| `ADMIN_TOKEN` | A long random string, for the operator command line. Keep a copy: `npm run trip-db` and the grant routes under `/api/admin/` use it as a bearer token. |

Deploy once more so the Worker starts with them (`npm run deploy`). Check it: open `https://<your portal host>/api/health`; it should answer.

The others (`AGENT_TOKEN`, `GITHUB_ISSUES_TOKEN` and so on) are optional and come with their extras below. A secret cannot be read back from Cloudflare (`npx wrangler secret list --config wrangler.deploy.jsonc` shows names only): keep your own copy of each value in a password manager.

## 8. The first account and the first trip

With no accounts nobody can invite anybody, so the first trip and its owner are made from your computer. Run these from `app/` with `WRANGLER_CONFIG` set. They write to your deployed database with your own `wrangler login`: `--remote` is what points them there, and `WRANGLER_CONFIG` selects your database.

1. **A trip.** Copy `../fixtures/trips/lisbon-porto/trip.json` (a made-up trip: dates, travelers, currency, time zone) to a file outside the repository, edit it to your trip, and add it to the index. Its hostname is attached as in step 5:

   ```
   npm run trips -- upsert first.example.com ~/my-trip.json --id first --remote
   ```

2. **Its first owner.**

   ```
   npm run accounts -- invite you@example.com --trip first --role owner --name "Your name" --remote
   ```

   It prints an accept link: open it, enter your address, and type the code that Resend emails you. `--name` must be the name the trip's data already uses for you (a traveler name in the trip's settings), or you sign in fine and see an empty plan. Then give yourself the rights to run the platform and make more trips:

   ```
   npm run accounts -- grant you@example.com platform.admin --remote
   npm run accounts -- grant you@example.com trips.create --remote
   ```

Or, the way `npm run setup` does it, with no trip yet: `npm run accounts -- owner you@example.com --name "Your name" --remote` makes your account with both rights. Sign in at the portal with the emailed code and make the first trip there (New trip). It can be run again safely.

`npm run accounts -- list --remote` shows accounts, grants and invitations. Sign in at your portal; later trips are made from it, and each trip's hostname is attached as in step 5. The trip's owner invites the other travelers from inside the app. Sign-in is by invitation only: nobody can create an account for themselves.

### If you cannot sign in

| Cause | What to do |
|---|---|
| A secret is missing (`BETTER_AUTH_SECRET`) | Sign-in answers 503. Set it and deploy again, or `npx wrangler rollback --config wrangler.deploy.jsonc`. |
| A Cloudflare Access application still sits in front of the Worker | A visitor meets Access's login first and the app's sign-in never loads. Remove the Access application from the Worker (Zero Trust, Access, Applications). |
| No account holds `platform.admin` | The last one cannot be revoked through the API. `npm run accounts -- grant <email> platform.admin --remote` (your `wrangler login`) or `PUT /api/admin/accounts/<id>/grants` with the `ADMIN_TOKEN` bearer restores one. |
| The cookie domain does not match the hostnames | Sign-in works per address but is not shared. Check the cookie in the browser's storage inspector (`__Secure-better-auth.session_token`, Domain = your cookie domain). |
| The portal hostname is not attached | The sign-in link has nowhere to go. Attach it (step 5). |
| A name that does not match | A display name that is not the trip's traveler name signs you in to an empty plan. Fix it in the database: `npx wrangler d1 execute <your database> --remote --config wrangler.deploy.jsonc --command "UPDATE trip_members SET display_name='<the name the trip uses>' WHERE trip_id='<trip id>' AND role='owner'"`. |

### What guards the sign-in code

Anyone can reach the sign-in page. In the order a request meets them:

1. The sign-in check (Turnstile, [below](#the-sign-in-check-turnstile)), before anything is written. A request without a token Cloudflare accepts for that address is refused, and when Cloudflare cannot answer the request is refused too.
2. Three code requests a minute from one client address.
3. Five code requests per email address per hour, whoever asks.
4. No mail goes to an address that has neither an account nor an invitation, and the answer is the same as for an invited one.
5. Three guesses per code. A code lasts five minutes and works once.

Anonymous requests that reach the Worker still count toward the account's monthly request allowance, including requests the Worker refuses.

Backups and exports contain a trip's data, not who may sign in. Memberships, invitations and grants are in the shared D1 (Time Travel covers it). After restoring a trip into a NEW id, add its owner with `npm run accounts -- invite ... --trip <new id>`. See [trip-database.md](trip-database.md).

## Optional extras

| Extra | What it needs | Without it |
|---|---|---|
| **Feedback as GitHub issues** | A fine-grained GitHub token, `GITHUB_ISSUES_TOKEN`, `GITHUB_ISSUES_REPO` | Reports are kept in the database and wait |
| **Booking emails**: forward a confirmation and it lands in the trip | Cloudflare Email Routing on a subdomain, one rule to the Worker, the `BOOKINGS_EMAIL` secret | The app says nothing about it |
| **Notifications**: push, with an email fallback | Web Push keys (`VAPID_*`), and for the fallback Cloudflare Email Sending and `NOTIFY_FROM` | No notifications |
| **The sign-in check** (Cloudflare Turnstile) | A Turnstile widget; `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET`. Recommended for a public address | No check beyond the code limits |
| **The assistant**: it triages ideas, reads booking emails and drafts the plan, through the same checked write path people use | A subscription for the AI you chose, its scheduled task pointed at your clone and [routine-prompt.md](../development/routine-prompt.md), and your `AGENT_TOKEN`. `ASSISTANT` says which AI it is, is Claude when unset, and is `none` for no assistant (setup writes that when you answer `no`; delete `AGENT_TOKEN` too to keep an earlier assistant out). Claude is proven: a Claude Code routine, woken after a change with `ROUTINE_FIRE_URL` and `ROUTINE_FIRE_TOKEN`. ChatGPT runs on a schedule with no wake-up, and running the trip skills there is still being shown. Its task's environment needs `ASSISTANT=chatgpt`, and `AGENT_TOKEN` as an HTTP secret allowed for the portal's hostname only, never pasted in a chat: [routine-prompt.md, "On ChatGPT"](../development/routine-prompt.md#on-chatgpt). Gemini is untried. The Worker holds no AI key and makes no AI calls. See [trip-skills.md](../development/trip-skills.md) | You plan by hand; everything else works |
| **The trip skills on your computer** | `app/.triage.env` ([below](#run-the-trip-skills-on-your-computer)) | The cloud routine only |
| **Image keys**: an icon for each trip, made by an image model | `GEMINI_API_KEY`, or `OPENAI_API_KEY` with `IMAGE_PROVIDER=openai`, in the routine's environment only ([configuration.md](configuration.md#the-routines-environment)) | Trips keep a plain seal tile |
| **Place photos** | `PHOTO_RULE`: `open` (the default) stores uploads and openly licensed photos; `credited` also stores photos found online with credit, source page and date, which is a legal choice you take on | `open` |
| **Map search** | On by default, using OpenStreetMap's public Nominatim, which asks for light use. `GEOCODER_URL` points at your own; `GEOCODER=off` turns it off. `GEOCODE_EVENT_ADDRESSES=on` also sends an event's typed address to it, which leaves your database: it is off by default | Off for event addresses |
| **Backups** | Daily to your R2 bucket, on whenever the bucket is bound. `BACKUPS=off` stops them ([trip-database.md](trip-database.md)) | On |
| **The test review**: a second model reads the tests a pull request changes | A Gemini key or a Copilot token in your repository's Actions settings ([below](#the-test-review)) | The **Test review** status passes as "not configured" |
| **Rate limiting on your zone** | A Cloudflare rule you write ([below](#rate-limiting-on-your-zone)) | No limit beyond the Worker's own |

On Workers Paid, set `D1_QUERY_LIMIT` to `1000`: the default (50) is the free plan's. `npm run setup` sets it for you.

### Feedback as GitHub issues

The app has a "Send feedback" form. Without setup, reports are kept in the database and wait. To get them as GitHub issues, **make a new private repository for them** (it can be empty). Do not use your fork: a fork of a public repository is public, so everyone could read what your travelers wrote. Nothing is sent to the original project. The steps:

1. **Create the token.** GitHub, your avatar, Settings, Developer settings, Personal access tokens, Fine-grained tokens, Generate new token. Resource owner: your own account. Repository access: only that private repository. Repository permissions: **Issues: Read and write** and nothing else (GitHub adds Metadata: Read-only on its own). Pick an expiry and put the date in your calendar. Copy the value once.
2. **Set the two secrets**, from `app/`: `npx wrangler secret put GITHUB_ISSUES_TOKEN --config wrangler.deploy.jsonc` (paste the value when asked), and `npx wrangler secret put GITHUB_ISSUES_REPO --config wrangler.deploy.jsonc` with the value `owner/name`. With either one unset, reports are kept and wait. The timer sends the waiting ones within five minutes once both are set.
3. **Create the labels** once, from `app/`: `GITHUB_ISSUES_REPO=owner/name npm run feedback-labels`, with the same private repository. Without that name it makes them in this checkout's repository, which is the wrong one. It uses your own `gh` sign-in, not the token. It only creates labels that are missing, so it is safe to run again. Run it again after an upgrade that adds a label (the release notes say so). Without the labels GitHub may refuse the issue, and the report waits.
4. **Test.** Sign in to the deployed app and send a report from the help page (Send feedback). An issue labelled `from-app` should appear within a minute.
5. **When the token expires or is replaced**, repeat steps 1 and 2. Reports sent meanwhile wait and go out at the next tick.

Each issue ends with a hidden line `<!-- trip-engine-feedback:<report id> -->`. A report whose last try ended without a clear answer (a timeout, a server error) is not simply made again: the next try first lists the repository's `from-app` issues and takes the one carrying that line. So do not remove the `from-app` label or the marker line from an issue a report might still be looking for. A routine's report uses `<!-- trip-engine-routine:<report id> -->` and the `from-routine` label the same way.

When your issues repository is not the project's, each issue the app files ends with a **Report this upstream** link. It opens a prefilled form on the project's repository carrying the app's version and the page's route, never the words the traveler typed, and the person decides whether to send it. `UPSTREAM_REPO` changes where it points (`off` removes it): [configuration.md](configuration.md).

### Booking emails

A traveler forwards a booking confirmation to the trip's own address and it appears under Emails on the Bookings page. The one thing you set up is one Cloudflare Email Routing rule.

How it works (`app/worker/booking-address.ts`). Every trip has the address `bookings+<label>-<6>@mail.example.com`, where `<label>` is the trip's address label and `<6>` is six random lower-case letters and digits, made the first time the address is shown. The Worker reads the trip from the part after the `+`. A `+tag` a sender adds after it is ignored, and renaming the trip's label does not change an address already given out. The trip owner replaces the six characters with "New address" on the Bookings page, and the old address stops working at once. Mail with no token, an unknown or replaced token, or while `BOOKINGS_EMAIL` is unset is refused while the sender is still connected, with one text that does not say which. Mail for a trip is accepted only from that trip's travelers.

1. **Pick the booking subdomain**, for example `mail.example.com`, one nothing else uses for mail. Email Routing must be enabled for it: Cloudflare dashboard, the domain, Email, Email Routing, Settings, Subdomains. Cloudflare adds the MX and SPF records. Do not press "Add missing records" for a notice about the apex domain if its mail goes elsewhere.
2. **Turn on plus-addressing** for that domain: Email Routing, Settings, "Enable subaddressing". The setting is per zone. A `user+detail@` address is then matched by the `user@` rule.
3. **Create the one rule**: Email Routing, Routing rules, Create address. Custom address `bookings` on the subdomain, action "Send to a Worker", destination your Worker. A catch-all rule is not used: Cloudflare offers it on the apex domain only.
4. **Set the secret**, from `app/`: `npx wrangler secret put BOOKINGS_EMAIL --config wrangler.deploy.jsonc`, with the value `bookings@mail.example.com` (the base address, lower case, no `+`). Until it is set the feature is off: no address is shown and mail is refused.
5. **Test with a real sender** before telling anyone. Open the Bookings page as a trip owner, copy the address, and from a traveler's mailbox (the sign-in address) forward a real booking confirmation to it. It should appear under Emails within a minute or two. Then try the other senders you use: several booking sites refuse or strip a `+` in an address typed into a form. Check refusals too: mail to `bookings@mail.example.com` with no `+token` should bounce at once with "This address does not accept mail." In Workers Logs the line is `email.received` with `decision` `stored` or the reason (`address_missing`, `address_unknown`, `address_off`, `not_traveler` and so on). It never holds an address.

If a site refuses a `+` address, the fallback is one rule per trip, `<label>-<6>@mail.example.com`, created through the Cloudflare API when a trip is created (200 rules per domain). The address's shape lives in one place (`formatBookingAddress` and `recipientToken` in `app/worker/booking-address.ts`).

### Notifications

How it works (`app/worker/notify.ts`). A notification goes to a person's devices by push. When none takes it (no device, every device gone or refusing) and the person has not chosen "push only" for that kind, the same title and body are emailed, with a link to the page in that trip. A person with one working device is never emailed as well.

**Push.** All three of `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT`, or none. From `app/`, `npx tsx scripts/vapid.ts` prints a key pair and writes nothing. Set each with `npx wrangler secret put <NAME> --config wrangler.deploy.jsonc`. The subject is a `mailto:` or `https:` contact the push services can reach: use the portal's address (`https://trips.example.com`) so no email address goes to them. Never make a second pair: a new public key cuts off every device that already said yes.

**Email fallback.** Without the binding or without `NOTIFY_FROM` no email is sent.

1. **Turn on Email Sending for a subdomain of its own.** Cloudflare dashboard, Email Service, Email Sending, Onboard Domain, the zone, and a subdomain nothing else uses (for example `notify.example.com`). Cloudflare shows the records before it adds them: three MX and one SPF on `cf-bounce.<subdomain>`, one DKIM on `cf-bounce._domainkey.<subdomain>`, one DMARC on `_dmarc.<subdomain>`. Use a subdomain, never the top level, when the domain's own mailboxes are with another provider: every record then sits under the subdomain. To undo, the sending domain's Settings, Disable removes the records.
2. **The binding** is `"send_email": [{ "name": "SEND_EMAIL" }]` in your configuration. `wrangler.example.jsonc` has it. It restricts neither sender nor recipient: the Worker only sends from `NOTIFY_FROM` to a member's own sign-in address.
3. **Set the From address**, from `app/`: `npx wrangler secret put NOTIFY_FROM --config wrangler.deploy.jsonc`, with the value `Trips <notify@notify.example.com>` (an address on the subdomain of step 1; it names no trip).
4. **Test.** As a member with notifications on and no device set up (or with the kind set to "Email" in Settings, Notifications), cause a notification. Look for an `http.outbound` line with target `send_email` and a `notify.send` line with `mailed: 1` in the Worker's logs, and for the email. Check the daily sending quota on the sending domain's Overview after the first email: it is shared by every subdomain of the account.

### The sign-in check (Turnstile)

One Cloudflare Turnstile widget covers every address. The code deploys with the check off. It turns on when both values below are set, with no deploy.

1. **Create the widget.** Cloudflare dashboard, Turnstile, Add widget. Name: anything. Hostname: the parent domain (the same as `COOKIE_DOMAIN`), which covers the portal and every trip address under it, so a new trip needs no step here. Widget mode: **Managed**. Leave pre-clearance off. Keep the page open: it shows the site key and the secret key.
2. **Set the two values**, from `app/`: `npx wrangler secret put TURNSTILE_SITE_KEY --config wrangler.deploy.jsonc` and paste the site key, then `npx wrangler secret put TURNSTILE_SECRET --config wrangler.deploy.jsonc` and paste the secret key. The site key is public, but it is a secret here so it stays out of git with the deployment's other values.
3. **Check it.** Open the portal signed out (a private window): the sign-in page loads the widget, which is usually invisible. Ask for a code for your own address: it arrives. Then `curl -s -X POST https://trips.example.com/api/auth/email-otp/send-verification-otp -H 'content-type: application/json' -d '{"email":"someone@example.com","type":"sign-in"}'` must answer 403 with `"code":"CHALLENGE_FAILED"`. If a real sign-in is refused, check the widget's hostname list in the dashboard. If every request answers 503 `CHALLENGE_UNAVAILABLE`, the secret is wrong (Workers Logs: `auth.challenge_refused` with `why: misconfigured`).

To turn it off: `npx wrangler secret delete TURNSTILE_SECRET --config wrangler.deploy.jsonc` (either value missing turns it off). Cloudflare's test keys do not work here: their token is solved on `example.com`, and the app accepts only a token solved on the address the request came to.

### The test review

Only for a copy that takes pull requests on its GitHub repository. It is off until you set `TEST_REVIEW_PROVIDER`. What it does: [testing.md](../development/testing.md#the-second-opinion). Reviews have run on GitHub through Copilot since 2026-12-30, at about $0.02 to $0.17 each. `gemini` has not been tried, so treat a first review through it as a trial.

The workflows run from your repository's default branch, so that branch must hold them, and Actions must be enabled (a fork's Actions tab). In each command, put your repository in place of `you/your-copy`, or `gh` may act on the original.

1. **Choose a provider.** `gemini` uses a Google AI Studio key and has Google models only, so it cannot review a change that Google's models wrote. `copilot` uses your GitHub Copilot plan and lists Google, OpenAI and Anthropic models.
2. **Make the key.**
   - `gemini`: create a key in [Google AI Studio](https://aistudio.google.com/docs/api-key).
   - `copilot`: create a fine-grained personal access token at <https://github.com/settings/personal-access-tokens/new>. Resource owner: your personal account, not an organisation. Repository access: public repositories is enough. Permissions, the Account tab: add **Copilot Requests**. Pick an expiry and note the date. Classic tokens do not work. ([GitHub's page](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/authenticate-copilot-cli), read 2026-12-30.) Your account needs a Copilot plan.
3. **Set the secret.** Each command asks for the value. Set the one for your provider:

   ```
   gh secret set GEMINI_API_KEY --repo you/your-copy
   gh secret set COPILOT_GITHUB_TOKEN --repo you/your-copy
   ```

4. **Say who may start a review.** The default is the repository's owner. A repository owned by an organisation must name people, since an organisation is nobody's login:

   ```
   gh variable set TEST_REVIEW_APPROVERS --body "login1,login2" --repo you/your-copy
   ```

5. **Set the limit**, if 2 paid reviews a pull request is not what you want: `gh variable set TEST_REVIEW_MAX --body 2 --repo you/your-copy`. **To have reviews of your own pull requests start by themselves**, set how many a day you will pay for: `gh variable set TEST_REVIEW_DAILY --body 20 --repo you/your-copy`. Without it, every review waits for the label.
6. **Know the cost.** One review is one request. At the prices in `test-review/models.json`, a Gemini review of the largest change allowed is roughly US$0.35, or US$0.85 stepped up (worked out from the size and output caps, not measured). Costs show in each review's comment as an estimate. The bill is in Google AI Studio's and Google Cloud's billing for `gemini`, and in GitHub's [AI usage](https://github.com/settings/billing) for `copilot` ([how to read it](https://docs.github.com/en/copilot/how-tos/manage-and-track-spending/monitor-ai-usage)). The workflows use GitHub's runners ([runners.md](runners.md#the-test-reviews-runner)).
7. **Make the two labels.**

   ```
   gh label create test-review --color fbca04 --description "An approver asks for one paid review of the tests." --repo you/your-copy
   gh label create test-review-waived --color d93f0b --description "An approver read the tests: no review for this commit." --repo you/your-copy
   ```

8. **Turn it on.** `gh variable set TEST_REVIEW_PROVIDER --body gemini --repo you/your-copy` (or `copilot`).
9. **Try it.** Open a pull request that changes a test. Its **Test review** status should say it is waiting. Put `test-review` on (or, with `TEST_REVIEW_DAILY` set, wait for green checks) and read the comment.
10. **Only then, if you want the status required**, from `app/`: `npm run github:apply -- --repo you/your-copy`. A required status that nothing sets blocks every merge, so do not run it before you have seen **Test review** on a pull request. The command also applies the rest of `.github/settings/` (the `main` ruleset with `PR gate`, squash merging only, the labels, the `production` environment, the approval of outside runs): [deploy-pipeline.md](deploy-pipeline.md) section 3.

**To turn it off** without blocking merges, set `gh variable set TEST_REVIEW_PROVIDER --body off --repo you/your-copy`. The status then passes as "not configured". A pull request already open keeps its old status until its checks run again: push, or re-run its "Pull request checks" run. Do not disable or delete the workflow while the status is required. If you must, first take `Test review` out of the ruleset (Settings, Rules).

### Run the trip skills on your computer

The cloud routine claims a trip with the agent token. On your own computer, the trip skills (`/trip-process-videos` above all, for the videos the cloud marked "Waiting to be watched", and `/trip-triage` when you run it by hand) use the operator's `TRIAGE_TOKEN` instead ([`.claude/skills/trip-README.md`](../../.claude/skills/trip-README.md)). It reaches every trip, so keep it on this computer only. Once per computer:

1. **Have the token's value.** It is the `TRIAGE_TOKEN` Worker secret. `npm run setup` already wrote it to `app/.triage.env`. If you no longer have it, make a new one from `app/`: `openssl rand -base64 48 | tee /dev/stderr | npx wrangler secret put TRIAGE_TOKEN --config wrangler.deploy.jsonc`, and copy the value it prints. Only your own computer holds this token, so a new value breaks nothing else.
2. **Write `app/.triage.env`** in an editor, never through a chat. It is in `.gitignore`. The repository's `.claude/settings.json` stops Claude Code from reading it with its `Read` tool; `source` in a shell is not covered by that rule.

   ```
   TRIP_API_URL=https://first.example.com
   TRIAGE_TOKEN=<the value>
   ```

   One file names one trip. To work on another trip, change `TRIP_API_URL`.
3. **Load it into the shell before a session.** `triage-client.ts` reads the file by itself, but `npm run plan` and `npm run agent -- context` read the shell's environment only and otherwise call `http://localhost:5173`. From `app/`: `set -a; source .triage.env; set +a`. In Claude Code, each command runs in a new shell, so put the same line at the start of each command that runs those two tools.
4. **Check it**, from `app/`: `npx tsx scripts/triage-client.ts pending` lists the trip's waiting work, and `npm run -s agent -- context` (after step 3) prints its settings. A 401 means the token is wrong. If the request goes to localhost, the file was not loaded.

A skill run takes the trip's lock with `npx tsx scripts/triage-client.ts lock owner-<UTC timestamp>` and always releases it with `unlock`, as in the skill.

### Rate limiting on your zone

The app itself limits requests that need it (sign-in codes, address checks). A rule on your Cloudflare zone is separate, and it is yours to write: nothing in this repository adds one.

If you add a per-IP burst rule, know what ordinary use costs, measured on the built app signed in to a made-up trip:

| Action | Requests the rule would count |
|---|---|
| A cold first visit (first load, service worker install, the page's reads) | 17 to 20, and about 95 more under skipped paths |
| A warm full reload | 6 to 8 |
| Moving between pages inside the app | 1 to 3 |
| The portal's trip list | 3 |

- Do not count `/assets/`, `/content/`, `/icons/`, `/motifs/`, `/api/img/` or `/webhooks/`. Everything else is counted: the page, `/api/*`, `/sw.js`, `/registerSW.js` and the manifest.
- A limit of 50 requests per 10 seconds per IP, then a 10-second block, holds for ordinary browsing and for fifteen pages in a minute in one signed-in browser. It does not hold for three cold loads in ten seconds (a fresh profile for each page, as a scripted check does): 51 to 60. Use 100 if you want room.
- A blocked browser gets Cloudflare's error 1015 page. Inside the app, page data reads fail and it shows "Can't reach the server". It clears by itself when the block ends.
- The service worker's helper scripts are served from `/assets/` and `/sw.js` is the only re-check the browser makes on each load, so skipping `/assets/` is enough for the rest.

## Upgrading

Nothing is pushed to your copy: an update reaches it when you take it. Watch the original repository's releases (Watch, Custom, Releases) to hear of one.

Update to a tag, not to `main`: a tag is a release that has been through the checks, and a feature that is not finished stays switched off until its release ([releases.md](releases.md)). Checking out a tag changes only your checkout: your deployed Worker keeps its old build, and the new migrations stay unapplied, until setup runs. From your clone of your fork:

```
git fetch upstream --tags
git checkout v1.1.0        # the tag you want
cd app && npm ci
npm run setup              # applies the new migrations and deploys; or by hand:
                           # npm run db:migrate:remote and npm run deploy, with WRANGLER_CONFIG set
```

If you changed the code yourself, keep your changes on a branch of your fork and merge the new tag into it (`git merge v1.1.0`) before running setup: that merge is where your changes and the release meet.

The release notes (GitHub Releases) list the migrations and the switches that turn on. Migrations run in order and only add, so skipping a release is safe: go to the next tag. A change that needs more than these steps is a new major version (`2.0.0`), and its notes say what to do.

**If a deploy goes wrong**, roll the Worker back: `npx wrangler rollback --config wrangler.deploy.jsonc`, or the Cloudflare dashboard, your Worker, Deployments. A rollback changes the Worker, never the database: its migrations stay applied, and the older Worker ignores the newer tables. The boundary is in [architecture.md](../development/architecture.md) section 10 (Rollback boundary), with a row per migration: a rollback is supported only to a Worker built after migration 0061. Before that, roll forward with a fix instead.

## Removing your copy

This deletes every trip in it for good. Save what you want to keep first, and open the copies to check them: each trip's data ([trip-database.md](trip-database.md)), and **separately its files**, because tickets, journal photos and published plans are in the buckets and in no export ([Files are not in an export](trip-database.md#files-are-not-in-an-export)). Your Worker's, database's and buckets' names are in `wrangler.deploy.jsonc`; check each name before you delete it, above all on an account that holds other things. In the Cloudflare dashboard, in this order:

1. Your Worker, Settings, Domains & Routes: remove the portal's hostname and every trip's. Their DNS records go with them.
2. Your Worker, Settings: delete it. Its secrets, its timer and each trip's own storage go with it.
3. R2: empty both buckets (a bucket with files in it cannot be deleted), then delete them.
4. D1: delete the database.

Then delete its API key in Resend, unless another copy of yours sends with the same key. On your computer, if this clone only ever set up this one copy, delete the clone. If it set up others too, keep `app/.setup/`: it holds their operator tokens. Running setup for one of them switches `app/.triage.env` and `app/wrangler.deploy.jsonc` back to it.

## Using the app

The field guide shows each flow with screenshots, for the people who use the app. It is built from your copy, offline: from `app/`, `npm run guide` writes a static site to `app/.guide/`, which you can open or put on any web host. The header of [`app/scripts/guide/run.ts`](../../app/scripts/guide/run.ts) explains the options.

## Where next

- [configuration.md](configuration.md): every setting.
- [trip-addresses.md](trip-addresses.md): attaching a trip's hostname.
- [trip-database.md](trip-database.md): inspecting, exporting, backing up and restoring a trip.
- [releases.md](releases.md): versions and switches.
- [deploy-pipeline.md](deploy-pipeline.md): deploying on every merge from GitHub Actions. You do not need it to host a copy by hand.
- [runners.md](runners.md): running the pipeline's jobs on your own computer.
- [CONTRIBUTING.md](../../CONTRIBUTING.md): changing the app.
