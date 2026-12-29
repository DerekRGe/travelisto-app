---
name: trip-research
description: Research for one trip through the Trip API - a candidate place, a topic such as when to go or the routes between places, or the entry rules for each traveler's nationality - written as a page in the trip's plan with sources and dates, plus option rows. Use when a place or topic needs researching, in the kickoff, or when an idea asks a question the plan cannot answer yet.
argument-hint: <place, topic, or "entry">
---

# Research for a trip

Commands run from `app/` on a claimed run (`.claude/skills/trip-README.md`, which also says a run never edits a skill); `plan` is `npm run -s plan --`.

## Read first

- `npm run -s agent -- context`: `settings` (dates, time zone, currency, country, languages), `profile` (interests, pace, style, mobility, food rules, must-dos, hard no's, departure cities, nationalities). If the profile is missing something the research depends on, say what you assumed in the page and ask the group in the run.
- What the plan has: `plan page` (pages), `plan find <place>` (rows), `plan days`.

## Rules

- **Current sources, never memory**: official sites first (tourism boards, parks, operators, government), then recent reviews and news to cross-check. Every fact that can change carries its source and the date checked: `(source: <link>, checked YYYY-MM-DD)`.
- Prices in the trip's currency, or the operator's with the trip's currency noted.
- Say whether each sight or activity needs booking ahead on the trip's dates, and when booking opens.
- Option rows keep `name_en` the place's short everyday name (maps label pins with it); detail goes in `notes`. Coordinates in WGS-84. Dedupe with `plan find` first. New rows are `status=suggested`, `source=<page path or idea id>`, `source_type=research`.
- Write for every traveler: plain steps, the official link, a warning about third-party sites that charge extra.
- Nothing decided here: route choices go through `/trip-itinerary`; big changes to the owner.

## A place

1. Page `research/destinations/<place-kebab>.md` (`plan page <path>` prints it if it exists; write with `plan page <path> --file <file>`): weather on the trip's dates, top sights with time needed and price, walks by length and difficulty against the profile's mobility, where to stay and lodging types, travel times to the other candidate places, food worth planning around, and **fit with the profile**: must-do, nice-to-have or skip, and why.
2. Rows for the places worth keeping: `plan add destinations|experiences|restaurants|hotels|places …`. The place itself, if new: `plan add destinations id=… status=suggested …`.
3. Reply with three lines on why or why not, the nights it deserves, and booking deadlines.

## A topic (when to go, routes, getting around)

A page under `research/planning/<topic>.md` with the facts, the options and a recommendation tied to the profile. Routes: driving or transit times between the candidate places, ferries or domestic flights, and anything that sells out on the trip's dates.

## Entry rules

Rules change: check them every time.
1. Each traveler's passport nationality, and residency where it matters, from the profile (the nationality only; never ask for or store a passport number). Missing: ask the group one question.
2. From the destination's official immigration, customs and biosecurity sites: who needs a visa, an electronic travel authority or a visa waiver; how to apply (official site or app only), cost, processing time and validity; arrival declarations; passport validity rules; any tourist levy and who is exempt; what may not be brought in.
3. Page `logistics/entry.md`: one section per nationality, every fact with its source and date checked.
4. A prep task per action with its deadline: `plan add prep-tasks id=prep-… topic=entry title=… due=YYYY-MM-DD who=<ids or all> why=… "steps=a | b" status=active`. `who` is the account ids of the travelers of that nationality, joined with `+` (`who=<id>+<id>`), so nobody else is asked to do it; a rule for every traveler, or one you cannot pin to people, is `who=all`, and the owner corrects it in the app. Anything due within a month: say so in the run summary.

## Finish

`plan check`, then `plan publish --summary "Research: <what>"` (not when `plan status` showed someone else's unpublished changes before you started).
