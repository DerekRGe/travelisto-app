/**
 * The local preview is apart from everything else on this machine (roadmap O.1): its own state folder for the database, R2 files and Durable
 * Objects, no inherited plan folder, and its own copy of the asset folder the built plan goes into.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { APP_DIR, contentRoot } from "./content-root";
import { main as seedPhotos } from "./fixture-photos";
import { makePreviewPublic, migrateArgs, PREVIEW_STATE, previewEnv } from "./preview-setup";
import { seedArgs } from "./trip-seed";

const APP = "/work/app";
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("the preview's own state", () => {
  const state = path.join(APP, PREVIEW_STATE);
  const persistedTo = (args: string[]) => args[args.indexOf("--persist-to") + 1];

  it("is not the shared local state", () => {
    expect(PREVIEW_STATE).not.toBe(".wrangler/state");
    expect(path.join(APP, PREVIEW_STATE)).not.toContain(path.join(".wrangler", "state"));
  });

  it("is where the migrations, the seed and the photos all write", async () => {
    const env = previewEnv({}, APP, "/plan");
    expect(persistedTo(migrateArgs(APP))).toBe(state);
    expect(persistedTo(seedArgs("/seed.sql", env))).toBe(state);
    expect(env.PREVIEW_STATE_DIR).toBe(state); // read by the Vite plugin's persistState (vite.config.ts)
    const seed = vi.fn(async (_state: string) => 0);
    expect(await seedPhotos(["seed"], env, seed)).toBe(0);
    expect(seed).toHaveBeenCalledExactlyOnceWith(state);
  });

  it("is used by the seeds only when the preview asks: the ordinary ones keep the shared state", async () => {
    expect(seedArgs("/seed.sql", {})).not.toContain("--persist-to");
    const seed = vi.fn(async (_state: string) => 0);
    await seedPhotos(["seed"], {}, seed);
    expect(seed).toHaveBeenCalledExactlyOnceWith(path.join(APP_DIR, ".wrangler", "state"));
  });
});

describe("what the preview's children inherit", () => {
  it("drops the plan folder overrides, the account variables and a stray output folder, and sets the preview's own", () => {
    const env = previewEnv(
      { TRIP_REPO: "/real/trip", TRIP_CONTENT_ROOT: "/real/plan", CONTENT_OUT: "/elsewhere", CLOUDFLARE_API_TOKEN: "x", CF_ACCOUNT: "y", PATH: "/bin" },
      APP,
      "/preview/plan",
    );
    expect(env.TRIP_REPO).toBeUndefined();
    expect(env.TRIP_CONTENT_ROOT).toBe("/preview/plan");
    expect(env.CLOUDFLARE_API_TOKEN).toBeUndefined();
    expect(env.CF_ACCOUNT).toBeUndefined();
    expect(env.PATH).toBe("/bin");
    expect(env.CONTENT_OUT).toBe(path.join(APP, ".preview", "public", "content"));
    expect(env.PREVIEW_PUBLIC_DIR).toBe(path.join(APP, ".preview", "public"));
  });

  it("makes the content root the preview's plan even when TRIP_REPO was set", () => {
    const env = previewEnv({ TRIP_REPO: "/real/trip" }, APP, "/preview/plan");
    expect(contentRoot(env)).toBe(path.resolve("/preview/plan"));
  });
});

describe("the preview's asset folder", () => {
  it("is a copy of public/ without its generated content, so a built plan never lands in the app's own", () => {
    const app = mkdtempSync(path.join(tmpdir(), "preview-public-"));
    dirs.push(app);
    mkdirSync(path.join(app, "public", "content"), { recursive: true });
    mkdirSync(path.join(app, "public", "icons"), { recursive: true });
    writeFileSync(path.join(app, "public", "content", "content.json"), "{}");
    writeFileSync(path.join(app, "public", "icons", "a.svg"), "<svg/>");
    const into = makePreviewPublic(app);
    expect(into).toBe(path.join(app, ".preview", "public"));
    expect(existsSync(path.join(into, "icons", "a.svg"))).toBe(true);
    expect(existsSync(path.join(into, "content"))).toBe(false);
  });
});
