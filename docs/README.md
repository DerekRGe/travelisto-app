# The docs

Grouped by what you are doing. New here? Start with the [README](../README.md).

## Running your own copy

| Guide | What it covers |
|---|---|
| [Hosting your own copy](hosting/self-hosting.md) | From nothing to a running app with `npm run setup`, by hand step by step, the optional extras, and upgrading |
| [Configuration](hosting/configuration.md) | Every setting the Worker reads, what it does and its default |
| [Trip addresses](hosting/trip-addresses.md) | Giving a new trip its own hostname |
| [A trip's database](hosting/trip-database.md) | Inspecting, exporting, backing up, restoring, archiving and deleting one trip |
| [Releases](hosting/releases.md) | How versions, tags and feature switches work, and what an upgrade brings |
| [Deploying from GitHub Actions](hosting/deploy-pipeline.md) | Optional: deploy on every merge, with the API token, repository settings and pull request checks |
| [Runners](hosting/runners.md) | Optional: run the pipeline's checks on your own machine, and keep pull requests from forks off it |

## Working on the code

Start with [CONTRIBUTING.md](../CONTRIBUTING.md): setting up, seeing the app with made-up data, the checks and pull requests. [AGENTS.md](../AGENTS.md) has the rules every change keeps, for people and coding agents alike.

| Guide | What it covers |
|---|---|
| [Architecture](development/architecture.md) | How the engine is built: data, sign-in and roles, the plan in the database, themes, creating a trip, the routine, costs and risks |
| [Testing](development/testing.md) | The test layers, which to write, which to run, and what the pipeline runs on its own |
| [PRODUCT.md](../PRODUCT.md) | Who the app is for and what it must do |
| [DESIGN.md](../DESIGN.md) | How the interface looks: colour roles, type, parts and the rules every trip's look keeps |
| [Email design](development/email-design.md) | How the engine's emails look and read |
| [The made-up trips' photos](development/fixture-photos.md) | How the photos in `fixtures/photos/` are added, kept small and kept safe in a public repository |
| [Trip skills](development/trip-skills.md) | How the `trip-*` agent skills grow, and the rules they keep |
| [The routine's prompt](development/routine-prompt.md) | The saved prompt of the optional Claude Code routine |
| [Write usage events](development/write-usage-events.md) | The name each queued write records |

## The build record

| | |
|---|---|
| [Roadmap](roadmap.md) | Open tasks, by phase, each with what counts as done |
| [Finished tasks](roadmap-done/) | Each finished task's text, by phase |
| [Decisions](decisions.md) | Every decision, dated, with its reason. Newest first |
| [How this was built](how-this-was-built.md) | How AI coding agents built it, with the numbers |
