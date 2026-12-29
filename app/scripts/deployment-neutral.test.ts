/**
 * The deployment-neutral check as a test (roadmap O.17), so `npm test` fails when one deployment's account, domain or
 * repository is written into the code or the configuration. Planted values prove each rule fires.
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { formatDeploymentHits, scanDeployment } from "./deployment-neutral";
import { DEPLOYMENT_ALLOW, deploymentRules } from "./deployment-neutral.rules";
import { scan } from "./trip-neutral";

const root = join(import.meta.dirname, "..", "..");

describe("deployment-neutral: nothing of one deployment is built in", () => {
  it("finds no account, domain, issues repository or mailbox in the code or the configuration", () => {
    const hits = scanDeployment();
    expect(hits.length ? formatDeploymentHits(hits) : "").toBe("");
  }, 30_000);

  it("has an allowance only for something that still matches, and says why", () => {
    for (const a of DEPLOYMENT_ALLOW) {
      expect(a.reason.length).toBeGreaterThan(10);
      expect(readFileSync(join(root, a.file), "utf8")).toContain(a.match);
    }
  });

  describe("what it catches", () => {
    const dir = mkdtempSync(join(tmpdir(), "deployment-neutral-"));
    const hitsFor = (file: string, text: string, env: NodeJS.ProcessEnv = {}) => {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), text);
      return scanDeployment(dir, env, [file]).map((h) => h.rule);
    };
    const hex32 = "0123456789abcdef0123456789abcdef";

    it("a Cloudflare account id set in a file", () => {
      expect(hitsFor("app/a.ts", `const account_id = "${hex32}";\n`)).toEqual(["account"]);
      expect(hitsFor("app/b.yml", `CLOUDFLARE_ACCOUNT_ID: ${hex32}\n`)).toEqual(["account"]);
      expect(hitsFor("app/c.ts", `const h = "${hex32}"; // a hash, not an account\n`)).toEqual([]);
    });

    it("a real D1 database id, but not a made-up one", () => {
      expect(hitsFor("app/wrangler.jsonc", `{ "database_id": "2b918d4f-e0bb-4764-b1e0-a4fb864793a3" }\n`)).toEqual(["d1-database-id"]);
      expect(hitsFor("app/wrangler.example.jsonc", `{ "database_id": "11111111-2222-4333-8444-555555555555" }\n`)).toEqual([]);
      expect(hitsFor("app/d.jsonc", `{ "database_id": "00000000-0000-0000-0000-000000000001" }\n`)).toEqual([]);
    });

    it("a domain, portal host or issues repository written into a configuration", () => {
      expect(hitsFor("app/wrangler.jsonc", `{ "vars": { "PORTAL_HOST": "portal.mydomain.org" } }\n`)).toEqual(["deployment-setting"]);
      expect(hitsFor("app/wrangler.jsonc", `{ "vars": { "GITHUB_ISSUES_REPO": "someone/their-trips" } }\n`)).toEqual(["deployment-setting"]);
      expect(hitsFor("app/wrangler.example.jsonc", `{ "vars": { "PORTAL_HOST": "portal.example.com" } }\n`)).toEqual([]);
      expect(hitsFor("app/wrangler.jsonc", `{ "routes": [{ "pattern": "x.mydomain.org", "custom_domain": true }] }\n`)).toEqual(["route"]);
    });

    it("a bare (YAML) value, and an `example` that is not a reserved example domain", () => {
      expect(hitsFor(".github/w.yml", `env:\n  PORTAL_HOST: portal.acme-travel.org\n`)).toEqual(["deployment-setting"]);
      expect(hitsFor(".github/w.yml", `env:\n  PORTAL_HOST: portal.example-travel.org\n`)).toEqual(["deployment-setting"]);
      expect(hitsFor("app/wrangler.jsonc", `{ "vars": { "PORTAL_HOST": "portal.example-travel.org" } }\n`)).toEqual(["deployment-setting"]);
      expect(hitsFor("app/wrangler.jsonc", `{ "vars": { "PORTAL_HOST": "portal.example.com.attacker.org" } }\n`)).toEqual(["deployment-setting"]);
    });

    it("lets a reserved example domain, a placeholder, a secret reference and a comment through", () => {
      for (const v of ["portal.example.com", "a.example.org", "trips.example.net", "portal.acme.test", "x.example", "localhost", "Travelisto <signin@mail.example.com>", "<your domain>", "your-domain.org", "${{ secrets.PORTAL_HOST }}"]) {
        expect(hitsFor(".github/w.yml", `env:\n  PORTAL_HOST: ${v}\n`), v).toEqual([]);
        expect(hitsFor("app/wrangler.example.jsonc", `{ "vars": { "PORTAL_HOST": "${v}" } }\n`), v).toEqual([]);
      }
      expect(hitsFor("app/wrangler.example.jsonc", `    //   "PORTAL_HOST": the portal's hostname (a subdomain of that domain),\n`)).toEqual([]);
      expect(hitsFor(".github/w.yml", `  # PORTAL_HOST: the portal's hostname\n`)).toEqual([]);
    });

    it("an operator's own git-ignored configuration (a different D1 id) is not read, so a self-hoster's `npm test` passes", () => {
      const own = mkdtempSync(join(tmpdir(), "deployment-neutral-own-"));
      mkdirSync(join(own, "app"), { recursive: true });
      writeFileSync(join(own, "app", "wrangler.deploy.jsonc"), `{ "d1_databases": [{ "binding": "DB", "database_name": "mine", "database_id": "2b918d4f-e0bb-4764-b1e0-a4fb864793a9" }], "vars": { "PORTAL_HOST": "portal.mydomain.org" } }\n`);
      expect(scanDeployment(own, {}).map((h) => h.rule)).toEqual([]);
      // The same lines in a tracked file are still caught.
      writeFileSync(join(own, "app", "wrangler.jsonc"), readFileSync(join(own, "app", "wrangler.deploy.jsonc")));
      expect(scanDeployment(own, {}).map((h) => h.rule).sort()).toEqual(["d1-database-id", "deployment-setting"]);
    });

    it("the upstream owner and a personal mailbox, with the fix in the report", () => {
      writeFileSync(join(dir, "app/e.ts"), `const repo = "DerekRGe/x"; const m = "someone@gmail.com";\n`);
      const hits = scanDeployment(dir, {}, ["app/e.ts"]);
      expect(hits.map((h) => h.rule).sort()).toEqual(["personal-mailbox", "upstream-owner"]);
      expect(formatDeploymentHits(hits)).toMatch(/GITHUB_ISSUES_REPO/);
      expect(formatDeploymentHits(hits)).toContain("deployment-specific");
    });

    it("a word the machine's environment lists (the domain, kept out of git)", () => {
      expect(hitsFor("app/f.ts", `const u = "https://trips.mydomain.org";\n`)).toEqual([]);
      expect(hitsFor("app/f.ts", `const u = "https://trips.mydomain.org";\n`, { DEPLOYMENT_NEUTRAL_WORDS: "mydomain.org, x" })).toEqual(["own-words"]);
      expect(deploymentRules({ DEPLOYMENT_NEUTRAL_WORDS: "abc" }).some((r) => r.id === "own-words")).toBe(false);
    });

    it("lets a listed allowance through, for that file only", () => {
      writeFileSync(join(dir, "app/g.ts"), `x = "DerekRGe";\n`);
      expect(scan(dir, ["app/g.ts"], deploymentRules({}), [{ file: "app/g.ts", match: "DerekRGe", reason: "a test of the allowance itself" }])).toEqual([]);
    });
  });

  it("the made-up example configuration has the same fields as the real one and names no real resource", () => {
    const example = readFileSync(join(root, "app", "wrangler.example.jsonc"), "utf8");
    const real = readFileSync(join(root, "app", "wrangler.jsonc"), "utf8");
    const keys = (s: string) => [...s.matchAll(/^ {2}"(\w+)"\s*:/gm)].map((m) => m[1]).sort();
    expect(keys(example)).toEqual(keys(real));
    expect(example).not.toContain("trip-engine-");
    expect(example).not.toContain("2b918d4f");
  });
});
