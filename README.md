# Travelisto

[![Latest release](https://img.shields.io/github/v/release/DerekRGe/travelisto-app?label=release)](https://github.com/DerekRGe/travelisto-app/releases/latest)
[![Browser tests](https://github.com/DerekRGe/travelisto-app/actions/workflows/browser-tests.yml/badge.svg?branch=main)](https://github.com/DerekRGe/travelisto-app/actions/workflows/browser-tests.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

**Travelisto is a self-hosted trip planner for friends, families and partners.** Plan the itinerary together, compare options, keep track of bookings and split expenses. Everyone can find the latest plan in one place.

![The itinerary on a laptop: each day of a trip to Portugal and Spain as a card, with the weather to expect, transport and what is still to book, beside a map of the route.](docs/media/itinerary.webp)

## Why host your own

- **No per-person or per-trip fee.** Cloudflare Workers Paid starts at US$5 a month, plus your domain and any usage above included allowances. [Cloudflare pricing](https://developers.cloudflare.com/workers/platform/pricing/)
- **Open source.** The app is MIT-licensed and has no premium tier, ads or analytics.
- **Control your data and updates.** You run Travelisto on your own Cloudflare account and choose when to install updates. You can export a trip's database as SQL, and its photos and files sit in your own storage bucket.

## What it does

1. **Decide together.** Put the options side by side, let everyone pick, and keep the answer where people can find it.
2. **Know what's next.** On the day, the next stop comes first, with directions one tap away.
3. **Split the costs.** Log what you paid in any of the trip's currencies and see who owes whom.

![Three numbered phone screens: 1, a group choosing between two places to stay; 2, the next stop during a trip; 3, who owes whom.](docs/media/phones.webp)

### Optional AI assistant

You can set up an AI assistant to research shared links and draft plans. Choose which one in `npm run setup`:

- **Claude** works. It needs a Claude subscription that supports Claude Code routines, and a change in the app can wake it.
- **ChatGPT** runs on its own schedule, with nothing to wake it. Running the trip skills there is still being shown.
- **Gemini** is untried.

To have it read forwarded booking confirmations, also set up Cloudflare Email Routing. Big changes, such as a different hotel or new dates, wait for approval. You can also add places, log bookings and update the plan by hand in the app.

A Gemini or OpenAI API key is optional for generating trip icons. [Optional features and setup](docs/hosting/self-hosting.md#optional-extras)

### More features

- **Works with poor signal.** Open your trip while connected so you can read the saved itinerary offline. Supported changes, such as logging expenses, queue until you reconnect.
- **Family can follow along.** Followers see the trip and its journal, without the bookings or the money. Afterwards, the journal becomes a keepsake.
- **Private by default.** People join by invitation, sign in with a code sent by email, and see only their own trips.
- **English and Mexican Spanish.** The interface is available in both languages. New trips start in English, and the trip owner can enable Mexican Spanish. The optional assistant can translate the plan itself.
- **Every trip in one place, each with its own look:** its own address, people, colours and drawings.

![The portal on a laptop: six trips, each with its own icon and countdown, and a button to make a new one.](docs/media/your-trips.webp)

The trips in these pictures are made up, and they come with the code. To click around them on your own computer, with no accounts and nothing deployed, use Node from `app/.nvmrc`:

```sh
git clone https://github.com/DerekRGe/travelisto-app.git travelisto && cd travelisto/app
npm ci && npm run preview:local
```

## Run your own copy

Before running setup, enable R2 on your **Workers Paid** account and make sure your domain's DNS is on that account. Verify a sending domain in Resend and create a sending API key for sign-in email. Resend's free tier includes 3,000 emails per month and 100 per day. You'll also need Git and the Node version in `app/.nvmrc`. [Resend pricing](https://resend.com/pricing)

Clone Travelisto and check out the tag shown under [Latest release](https://github.com/DerekRGe/travelisto-app/releases/latest). If you want a GitHub fork for your own changes, fork first and substitute `https://github.com/YOUR-GITHUB-USERNAME/travelisto-app.git` in the clone command.

```sh
git clone https://github.com/DerekRGe/travelisto-app.git trips && cd trips
git remote add upstream https://github.com/DerekRGe/travelisto-app.git
git fetch upstream --tags
git checkout v1.0.1  # Example tag. Use the latest release shown on GitHub.
cd app && npm ci && npm run setup
```

`npm run setup` signs you in to Cloudflare if needed, creates the database and storage, deploys the app and creates your owner account. It is safe to run again. After setup, attach the portal's hostname in Cloudflare. Each trip gets its own hostname, which you attach when you create the trip.

**To update,** fetch the newest release, check it out, and run `npm ci && npm run setup` again.

The full guide is [Hosting your own copy](docs/hosting/self-hosting.md): each step, the optional extras, what they cost, and upgrading.

## Work on the code

[CONTRIBUTING.md](CONTRIBUTING.md) covers setting up, seeing the app on your machine with made-up data (`npm run preview:local`), the checks, and how a pull request is labelled and reviewed. [docs/README.md](docs/README.md) lists every guide, grouped by what you are doing.

The engine was built almost entirely with AI coding agents (Claude Code), with a person deciding and reviewing; [docs/how-this-was-built.md](docs/how-this-was-built.md) says how, with the numbers. [AGENTS.md](AGENTS.md) holds the rules any coding agent (or person) follows here.

## What is in the repository

| | |
|---|---|
| `app/` | The engine: a React app and a Hono API in one Cloudflare Worker. One build serves every trip |
| `fixtures/trips/` | Made-up trips at real places; the checks run against the primary one, the local preview seeds them all |
| `docs/` | Guides for running a copy and for working on the code, and the build record: decisions, roadmap |
| `ci/` | The container image and scripts for running the pipeline on your own machine |
| `.claude/` | Skills and hooks for coding agents, including the `trip-*` skills that work on a trip's plan |

## Self-hosting and third-party services

Travelisto is provided “as is” under the [MIT licence](LICENSE). If you host a copy, you manage its security, access, updates, backups and recovery. The built-in backups cover the trip database. Back up files such as tickets and journal photos separately. [Backup and restore guide](docs/hosting/trip-database.md#daily-backups-in-r2)

Forks may change how Travelisto works or handles trip data. For questions about a fork's changes or a specific deployment, contact the fork maintainer or the person running that copy.

Travelisto is developed independently of Anthropic, OpenAI and Google. If you enable the optional AI assistant, the AI you chose can process trip content, including forwarded booking confirmations. Check AI-generated booking details against the original confirmation.

If you find a security issue in Travelisto, [report it privately on GitHub](https://github.com/DerekRGe/travelisto-app/security/advisories/new).

## Licence

MIT: see [LICENSE](LICENSE).
