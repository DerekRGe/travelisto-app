/** A job's install on the local runner (roadmap T.12): the cached packages for this lockfile, or `npm ci` in full. */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cacheName, choose, withoutScripts } from "./ci-install";

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) {
    spawnSync("chmod", ["-R", "u+w", dir]);
    rmSync(dir, { recursive: true, force: true });
  }
});

const pkg = { dependencies: { hono: "^4.0.0" }, devDependencies: { vitest: "5.0.0" } };
const lock = (root: object = pkg) => ({ lockfileVersion: 3, packages: { "": root, "node_modules/hono": { version: "4.1.0" } } });

const POSTINSTALL = { postinstall: "node -e \"require('fs').writeFileSync('postinstall-ran','')\"" };
const text = (value: object) => `${JSON.stringify(value, null, 2)}\n`;

/**
 * A checkout's app folder, a cache folder holding the tar made from `cached` (a lockfile and a package.json, as main had them), and
 * an `npm` whose `ci` only records how it was called and exits with `npmCi`.
 */
function fixture(o: { cached?: { lockfile: object; manifest: object }; lockfile?: object; manifest?: object; npmCi?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "ci-install-test-"));
  scratch.push(dir);
  const app = join(dir, "app");
  const cache = join(dir, "cache");
  const bin = join(dir, "bin");
  for (const d of [app, cache, bin, join(app, "node_modules")]) mkdirSync(d);
  writeFileSync(join(app, "node_modules", "left-over"), "from an earlier install");
  const lockText = text(o.lockfile ?? lock());
  writeFileSync(join(app, "package-lock.json"), lockText);
  writeFileSync(join(app, "package.json"), text({ scripts: POSTINSTALL, ...(o.manifest ?? pkg) }));
  if (o.cached) {
    const made = join(dir, "made");
    mkdirSync(join(made, "node_modules", "hono"), { recursive: true });
    writeFileSync(join(made, "node_modules", "hono", "index.js"), "cached");
    const tar = join(cache, cacheName(text(o.cached.lockfile), text(o.cached.manifest)));
    expect(spawnSync("tar", ["-cf", tar, "-C", made, "node_modules"]).status).toBe(0);
  }
  // `npm ci` only leaves a mark; `npm run` is the real npm, so the package's own postinstall really runs.
  const realNpm = spawnSync("which", ["npm"], { encoding: "utf8" }).stdout.trim();
  writeFileSync(join(bin, "npm"), `#!/bin/bash\nif [ "$1" = ci ]; then echo "$*" > npm-ci-ran; exit ${o.npmCi ?? 0}; fi\nexec "${realNpm}" "$@"\n`, { mode: 0o755 });
  const install = () => spawnSync(process.execPath, [join(import.meta.dirname, "ci-install.ts")], { cwd: app, encoding: "utf8", env: { PATH: `${bin}${delimiter}${process.env.PATH}`, TRIP_CI_NPM_CACHE: cache } });
  return { app, cache, install, lockText };
}

const MAIN = { lockfile: lock(), manifest: pkg };

describe("the job's install on the local runner", () => {
  it("two installs in a row on one lockfile both unpack the cache: no npm ci, the old node_modules gone, the package's postinstall run", () => {
    const f = fixture({ cached: MAIN });
    for (const _ of [1, 2]) {
      const r = f.install();
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
      expect(r.stdout).toContain("Unpacking the runner's cached packages");
      expect(readFileSync(join(f.app, "node_modules", "hono", "index.js"), "utf8")).toBe("cached");
      expect(existsSync(join(f.app, "node_modules", "left-over"))).toBe(false);
      expect(existsSync(join(f.app, "postinstall-ran"))).toBe(true);
      expect(existsSync(join(f.app, "npm-ci-ran"))).toBe(false);
    }
  });

  it("a changed lockfile misses the cache and installs in full", () => {
    const changed = { ...pkg, dependencies: { hono: "^4.2.0" } };
    const f = fixture({ cached: MAIN, lockfile: lock(changed), manifest: changed });
    const r = f.install();
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("Installing in full: the runner's cache does not hold the packages for this package-lock.json and package.json.");
    expect(readFileSync(join(f.app, "npm-ci-ran"), "utf8").trim()).toBe("ci");
    expect(existsSync(join(f.app, "node_modules", "hono"))).toBe(false);
  });

  it("one changed byte of the lockfile is another lockfile", () => {
    const f = fixture({ cached: MAIN });
    writeFileSync(join(f.app, "package-lock.json"), `${f.lockText}\n`);
    expect(choose(f.app, f.cache)).toHaveProperty("why");
  });

  it.each([
    ["a dependency the lockfile does not have", { ...pkg, dependencies: { hono: "^4.0.0", "left-pad": "1.0.0" } }],
    ["an override", { ...pkg, overrides: { hono: "3.0.0" } }],
    ["another engine", { ...pkg, engines: { node: ">=30" } }],
  ])("a package.json with %s, on main's lockfile, goes to npm ci, and npm's refusal is the step's", (_what, manifest) => {
    const f = fixture({ cached: MAIN, manifest, npmCi: 1 });
    const r = f.install();
    expect(r.stdout).toContain("Installing in full");
    expect(existsSync(join(f.app, "npm-ci-ran"))).toBe(true);
    expect(r.status).toBe(1);
    expect(existsSync(join(f.app, "node_modules", "hono"))).toBe(false);
  });

  it("a package.json that differs from main's only in its scripts still uses the cache", () => {
    const f = fixture({ cached: MAIN });
    writeFileSync(join(f.app, "package.json"), text({ scripts: { ...POSTINSTALL, "new-script": "echo hello" }, ...pkg }));
    expect(choose(f.app, f.cache)).toHaveProperty("tar");
  });

  it("a checkout with its own npm settings installs in full", () => {
    const f = fixture({ cached: MAIN });
    writeFileSync(join(f.app, ".npmrc"), "registry=https://registry.example.test/\n");
    expect(choose(f.app, f.cache)).toEqual({ why: "this checkout has its own npm settings (.npmrc)" });
  });

  it("with no cache folder (GitHub's runners, a developer's machine) it is npm ci, and npm's failure is the step's", () => {
    const f = fixture();
    rmSync(f.cache, { recursive: true });
    expect(choose(f.app, f.cache)).toEqual({ why: "there is no runner cache here" });
    expect(f.install().status).toBe(0);
    expect(existsSync(join(f.app, "npm-ci-ran"))).toBe(true);
  });

  it("a cache the job cannot write to still installs: the job only reads it", () => {
    const f = fixture({ cached: MAIN });
    spawnSync("chmod", ["-R", "a-w", f.cache]);
    expect(f.install().status).toBe(0);
    expect(readFileSync(join(f.app, "node_modules", "hono", "index.js"), "utf8")).toBe("cached");
    chmodSync(f.cache, 0o755);
  });
});

describe("the cache's name", () => {
  it("is the lockfile's hash, then the hash of package.json without its scripts", () => {
    const name = cacheName("lock", '{"name":"x","scripts":{"a":"b"},"dependencies":{}}');
    expect(name).toMatch(/^[0-9a-f]{64}-[0-9a-f]{64}\.tar$/);
    expect(cacheName("lock", '{"name":"x","dependencies":{}}')).toBe(name);
    expect(cacheName("lock2", '{"name":"x","dependencies":{}}')).not.toBe(name);
    expect(cacheName("lock", '{"name":"x","dependencies":{},"overrides":{"a":"1"}}')).not.toBe(name);
  });

  it("the maker's package.json has every field but scripts", () => {
    expect(JSON.parse(withoutScripts('{"name":"x","scripts":{"postinstall":"node evil.js"},"overrides":{"a":"1"}}'))).toEqual({ name: "x", overrides: { a: "1" } });
  });
});
