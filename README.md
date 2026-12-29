# Travelisto

[![Latest release](https://img.shields.io/github/v/release/DerekRGe/travelisto-app?label=release)](https://github.com/DerekRGe/travelisto-app/releases/latest)
[![Browser tests](https://github.com/DerekRGe/travelisto-app/actions/workflows/browser-tests.yml/badge.svg?branch=main)](https://github.com/DerekRGe/travelisto-app/actions/workflows/browser-tests.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

**The self-hosted trip planner for groups.** For friends, families and partners, even when you live in different countries: one place to plan the trip together, with the itinerary, bookings, budget and ideas everyone can find.

A group chat loses things. The hotel link, the flight times and what you all agreed on scroll away. Here they stay in one plan that everyone sees, on your own account.

- **No travel-app subscription.** Hosting it costs about US$5 a month plus a domain, however many trips you plan.
- **No charge per person or per trip.** Invite everyone.
- **No app maker who can shut it down mid-plan.** The code and the data are yours.
- **Bring your own AI, if you like.** Connect your Claude subscription and it reads the links and booking emails your group sends in, does the research and drafts the plan for you.

![The itinerary on a laptop: each day of a trip to Portugal and Spain as a card, with the weather to expect, transport and what is still to book, beside a map of the route.](docs/media/itinerary.webp)

## Why host your own

- **One small bill, whatever you plan.** Hosting costs US$5 a month on Cloudflare, plus a domain (about US$10 a year). That covers every trip and everyone you invite; a few travelers stay well inside what is included.
- **Every feature is included.** There is no premium tier, no ads and no analytics. The code is MIT-licensed, so you can change anything.
- **Your plans stay yours.** They live in your own database and storage. You can export a trip's data to a plain SQL file, and its photos and files sit in your own storage bucket.
- **Nothing changes until you say so.** Updates are releases you choose to take.

You do the setup, and you choose when to update. It runs only on Cloudflare.

## What it does

1. **Decide together.** Put the options side by side, let everyone pick, and keep the answer where people can find it.
2. **Know what's next.** On the day, the next stop comes first, with directions one tap away.
3. **Split the costs.** Log what you paid in any of the trip's currencies and see who owes whom.

![Three numbered phone screens: 1, a group choosing between two places to stay; 2, the next stop during a trip; 3, who owes whom.](docs/media/phones.webp)

### The AI assistant

It is optional, and it runs on your own Claude subscription. People send in a link, a restaurant or a booking email; the assistant looks it up and updates the plan. Big changes, such as a different hotel or new dates, wait for approval. It can also draft a first plan for a new trip.

It works with Claude only for now. A Gemini or OpenAI key can be added to make trip icons, nothing more.

Without the assistant, you do those jobs yourself in the app: adding places, logging bookings and putting the group's decisions into the plan. The rest works the same.

### Additionally...

- **Works with poor signal.** The plan is kept on your phone, and the app says when something is waiting to send.
- **Family can follow along.** Followers see the trip and its journal, without the bookings or the money. Afterwards, the journal becomes a keepsake.
- **Private by default.** People join by invitation, sign in with a code sent by email, and see only their own trips.
- **English and Mexican Spanish.** The app's own text comes in both, with no AI needed. What you write in the plan stays as you wrote it unless you use the assistant, which translates it.
- **Every trip in one place, each with its own look:** its own address, people, colours and drawings.

![The portal on a laptop: six trips, each with its own icon and countdown, and a button to make a new one.](docs/media/your-trips.webp)

The trips in these pictures are made up, and they come with the code. To click around them on your own computer, with no accounts and nothing deployed, use Node from `app/.nvmrc`:

```sh
git clone https://github.com/DerekRGe/travelisto-app.git travelisto && cd travelisto/app
npm ci && npm run preview:local
```

## Run your own copy

You need:

- a Cloudflare account on **Workers Paid** (US$5 a month);
- a domain whose DNS is on that account;
- a [Resend](https://resend.com) account for sign-in emails (the free tier is enough);
- a computer with Git and the Node version in `app/.nvmrc`.

Fork this repository on GitHub, then:

```sh
git clone <your fork> trips && cd trips
git remote add upstream https://github.com/DerekRGe/travelisto-app.git
git fetch upstream --tags && git checkout v1.0.0   # or a newer release, if there is one
cd app && npm ci && npm run setup
```

`npm run setup` signs you in to Cloudflare, asks a few questions, creates the database and storage, deploys the app and makes your account. It then lists the steps left to do by hand: attaching your address and verifying your email domain. It is safe to run again.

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

## Licence

MIT: see [LICENSE](LICENSE).
