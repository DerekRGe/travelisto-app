# Roadmap, finished: phase G

_Finished tasks moved from [`roadmap.md`](../roadmap.md), text unchanged and in their original order. The phase's done-when, status and any open task are in that file. Paths in the text are written as they were there: relative to `docs/`._

## Phase G. The assistant on ChatGPT or Gemini

- [x] G.1 Find out what each service can do on a person's own subscription, from its current documentation and one trial run each: run on a schedule with nobody's computer on, be started by a web request, hold secrets, reach the trip's address, and read a repository's skills. For any "no", say what replaces it (a schedule instead of a wake-up; the host's own computer or a GitHub Actions job; an API key and what it costs). Done when: a table for Claude, ChatGPT (Codex) and Gemini is in `docs/development/architecture.md`, and the maintainer has chosen the way for each. Table written on 2026-12-30 from the documentation (architecture section 9, "Which agent can run the assistant"). Left: the trial runs, and the maintainer's choice.
  - Result (2026-12-30): the table, the trials and the choice for each are in `docs/development/architecture.md` section 9, "Which agent can run the assistant". ChatGPT ran on a schedule in Codex Cloud with no computer. The maintainer closed the task without a Gemini trial.
- [x] G.2 One setting for the wake-up: the Worker sends the request its service expects, or none. Claude stays the default and existing copies need no change. Done when: Worker tests cover each choice and an unset one.
  - Result (2026-12-30): the variable `ASSISTANT` (`app/worker/assistant.ts`); `app/worker/routine-waker.test.ts` covers Claude, ChatGPT, Gemini, unset, misspelt, and Claude with its address or token missing.
- [x] G.6 A Spanish Tuesday is not March. "Tue 9 – Sun 14 February" is translated as "mar 9 – dom 14 de febrero", and `app/src/shared/facts.ts` reads "mar 9" as 9 March, so a correct line is refused and stays English (seen with Claude and ChatGPT on the fixture plan, 2026-12-30). Done when: that line passes, and a translation that really changes a date to March is still refused.
  - Result (2026-12-30): `app/src/shared/facts.ts`; `segments.test.ts`, "a Spanish Tuesday is not March". Claude's translation of the fixture plan went from 343 of 346 lines to all 346. What it leaves is G.7.
