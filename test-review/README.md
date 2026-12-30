# The test review

`app/scripts/test-review.ts` asks a model which bug a change's tests would miss (roadmap V.9). This folder is what it reads:
`prompt.md`, `models.json` and the made-up cases in `benchmark/`. The script's header says how to run it.

`models.json` lists families in the order they are tried. Prices are US dollars per million tokens, read on 2026-12-29 from
[Google's pricing](https://ai.google.dev/gemini-api/docs/pricing) and
[GitHub's](https://docs.github.com/en/copilot/reference/copilot-billing/models-and-pricing); a model without one reports
"price unknown". A new model is taken only in a pull request, after `npm run test-review -- --benchmark --model <id>` (V.13).
`.github/workflows/test-review-models.yml` looks for new ones monthly (`app/scripts/test-review-models.ts`; its header says
where each list comes from. Copilot's is the public data behind GitHub's supported-models page, so it is what Copilot
offers in general: check that the plan has a model, and its id, with `/model`).

A benchmark case is `case.json` (what a good review must say) beside `base/` and `head/`, the files before and after. They
are text to be read, never run.
