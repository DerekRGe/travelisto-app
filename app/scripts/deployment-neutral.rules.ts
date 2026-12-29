/**
 * The deny-list of the deployment-neutral check (scripts/deployment-neutral.ts), as data.
 *
 * Roadmap O.17: nothing of one deployment is built in. The domain, the portal's hostname, the sign-in From, the issues repository,
 * the booking address and the Cloudflare account are the deployment's own: Worker variables or secrets, or the pipeline's secrets.
 * This file names what must not be written into the code or the configuration. It does not name the maintainer's domain: the repository
 * is to be public, and a list of one person's domains in it would be the leak the check exists to stop. Instead it matches the
 * shapes (an account id, a literal domain in a configuration, a personal mailbox, the upstream owner), and it reads more words from the
 * environment (DEPLOYMENT_NEUTRAL_WORDS, comma-separated: put the domain there on the machine that runs the check, never in git).
 *
 * The scan reuses trip-neutral's folders and file types. This file and its test are skipped, because the shapes have to be written somewhere.
 */
import type { Allow, DenyRule } from "./trip-neutral.rules";

/** Words a deployment adds from its own environment: its domain, its account's name. Never read from a file in git. */
export const extraWords = (env: NodeJS.ProcessEnv = process.env): string[] =>
  (env.DEPLOYMENT_NEUTRAL_WORDS ?? "")
    .split(",")
    .map((w) => w.trim())
    .filter((w) => w.length >= 4);

/** A deployment-only value written in a configuration: its name as a key, then any value (quoted or bare, as in YAML) that is not a made-up one or empty. */
const SETTING_KEYS = "COOKIE_DOMAIN|PORTAL_HOST|SIGN_IN_FROM|BOOKINGS_EMAIL|NOTIFY_FROM|GITHUB_ISSUES_REPO|RESERVED_LABELS|CLOUDFLARE_ACCOUNT_ID|account_id";

/**
 * A made-up value: a reserved example domain as a whole name (example.com/.org/.net, anything under them, *.example, *.test, *.localhost,
 * localhost), or an explicit placeholder (`<domain>`, `$VAR`, `{{ ... }}`, `your-...`, `changeme`). `portal.example-travel.org` is not one.
 * Matched against the rest of the value (up to a quote, a comma or the end of the line), so a From such as `Travelisto <signin@mail.example.com>` passes.
 */
const MADE_UP = "(?:[^\"'\\n,}]*[.@/ ])?(?:example\\.(?:com|org|net)|[^\"'\\n,}.<>@/ ]+\\.(?:example|test|localhost)|localhost)(?:[:/>\"',}\\s]|$)";
const PLACEHOLDER = "(?:[<${]|your[-_ ]|changeme)";
// A comment line (`//`, `#`, `*`) documents a key; it holds no value.
const SETTING_PATTERN = `^(?!\\s*(?://|#|\\*)).*?["']?(?:${SETTING_KEYS})["']?\\s*[:=]\\s*["']?(?!${PLACEHOLDER})(?!${MADE_UP})[^"'\\s,}#][^"'\\n]*`;

export const deploymentRules = (env: NodeJS.ProcessEnv = process.env): DenyRule[] => {
  const rules: DenyRule[] = [
    {
      id: "account",
      words: [],
      // A Cloudflare account id is 32 hex digits: a literal one set as an account id, in code or in a config or workflow.
      patterns: ["(?:account_?id|CLOUDFLARE_ACCOUNT_ID)[\"']?\\s*[:=]\\s*[\"']?[0-9a-f]{32}\\b"],
      fix: "A Cloudflare account id is the deployment's own: it is the repository secret CLOUDFLARE_ACCOUNT_ID (docs/hosting/deploy-pipeline.md), never a line in a file. Delete it and read it from the environment.",
    },
    {
      id: "d1-database-id",
      words: [],
      // A real database id, not an obviously made-up one (all one digit, as in the test configuration's 0000…1, or the example's 1111…).
      patterns: ['"database_id"\\s*:\\s*"(?!0{8}-|1{8}-)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"'],
      fix: "A D1 database id belongs to one deployment's own configuration: only wrangler.jsonc holds it (listed in DEPLOYMENT_ALLOW). Use a made-up id (11111111-2222-4333-8444-555555555555) in an example, a test or a doc.",
    },
    {
      id: "deployment-setting",
      words: [],
      onlyUnder: ["app/wrangler", "app/worker/trip-db/wrangler", ".github/"],
      patterns: [SETTING_PATTERN],
      fix: "The domain, the portal's hostname, the sign-in From, the booking address and the issues repository are Worker variables or secrets a deployment sets for itself (docs/hosting/configuration.md), not values in a file in git. Take the line out of the configuration or the workflow; in an example write a made-up one on example.com.",
    },
    {
      id: "route",
      words: [],
      onlyUnder: ["app/wrangler"],
      patterns: ['"(?:routes?|custom_domain|zone_name|zone_id)"\\s*:'],
      fix: "A route, a Custom Domain or a zone names one deployment's domain. The engine attaches hostnames by hand (docs/hosting/trip-addresses.md), so no `routes` belong in a configuration in git.",
    },
    {
      id: "upstream-owner",
      words: ["DerekRGe"],
      fix: "The upstream repository's owner is not the deployment's: the issues repository is the secret GITHUB_ISSUES_REPO, and a link to the upstream belongs in the docs, not in code or configuration.",
    },
    {
      id: "personal-mailbox",
      words: [],
      patterns: ["[\\w.+-]+@(?:gmail|googlemail|icloud|me|mac|outlook|hotmail|live|yahoo|proton|protonmail|pm)\\.[a-z]{2,}"],
      fix: "A personal mailbox is private data (AGENTS.md rule 4). Use a made-up address on example.com (you@example.com).",
    },
  ];
  const own = extraWords(env);
  if (own.length) {
    rules.push({
      id: "own-words",
      words: own,
      fix: "A word you listed in DEPLOYMENT_NEUTRAL_WORDS (your domain or account name) is written into a file. Read it from a Worker variable or secret instead (docs/hosting/configuration.md).",
    });
  }
  return rules;
};

/**
 * What may still match, each with a reason. The maintainer's deployment keeps its D1 id in the tracked wrangler.jsonc, because the
 * pipeline deploys with that file as it stands (`npx wrangler deploy` in .github/workflows/deploy.yml). A self-hoster does not edit
 * it: they copy wrangler.example.jsonc to the git-ignored app/wrangler.deploy.jsonc and set WRANGLER_CONFIG (docs/hosting/self-hosting.md).
 * When the pipeline reads the deployment's own configuration from a secret or an untracked file (roadmap O.18/O.21), this entry goes.
 */
export const DEPLOYMENT_ALLOW: Allow[] = [
  { file: "app/worker/upstream.ts", match: "DerekRGe", reason: "the engine's own public upstream is a fact about the engine, not a deployment: it is the default of the UPSTREAM_REPO setting for the \"Report this upstream\" link, and a fork overrides it (O.21)" },
  { file: "README.md", match: "DerekRGe", reason: "the address to clone the public repository from (O.23)" },
  { file: "docs/hosting/self-hosting.md", match: "DerekRGe", reason: "the address to clone the public repository from (O.23)" },
  { file: "app/wrangler.jsonc", match: "\"database_id\": \"2b918d4f-e0bb-4764-b1e0-a4fb864793a2\"", reason: "the one deployment's own configuration: the deploy workflow runs wrangler with this file until a self-hoster's file can replace it" },
];

/**
 * Files this check does not read: its own rules and its test, which write the shapes out, and an operator's own configuration.
 * app/wrangler.deploy.jsonc is git-ignored (a copy of wrangler.example.jsonc with the deployment's own ids), so it is never in the
 * repository; the scan walks the folder, so it has to be left out here for a self-hoster's `npm test` (docs/hosting/self-hosting.md).
 */
export const DEPLOYMENT_SKIP = ["app/scripts/deployment-neutral.rules.ts", "app/scripts/deployment-neutral.test.ts", "app/wrangler.deploy.jsonc"];
