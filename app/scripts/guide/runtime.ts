/**
 * Runs the flows against a local preview (roadmap O.5): one browser, one context per flow, the signed-in account and the trip's day switched
 * through the preview's own routes (`PUT /api/dev/user`, `PUT /api/dev/today`, worker/dev-routes.ts), never through the database. A step whose
 * action throws is recorded as not driven, with the reason; its picture is never invented.
 */
import { mkdirSync } from "node:fs";
import path from "node:path";
import { type Browser, type BrowserContext, chromium, type Page } from "@playwright/test";
import type { Flow, FlowContext, Role, RoutineApi, Step } from "./flow";
import { makeRoutine } from "./routine";

/** The fixture trip's sample accounts (src/test/seed-people.ts): the owner, a traveler and a follower. */
export const ROLE_EMAIL: Record<Role, string> = { owner: "alex@example.com", traveler: "blair@example.com", "traveler-2": "casey@example.com", follower: "mum@example.com" };

export const PHONE = { width: 390, height: 844 } as const;
export const LAPTOP = { width: 1280, height: 800 } as const;

export interface StepResult {
  id: string;
  /** driven: the action ran (and its pictures were taken, when asked). not-driven: the action failed; `reason` says why. */
  status: "driven" | "not-driven";
  reason?: string;
  /** File names, relative to the flow's folder. */
  phone?: string;
  laptop?: string;
}
export interface FlowResult {
  flow: Flow;
  steps: StepResult[];
}

const firstLine = (e: unknown): string => (e instanceof Error ? e.message : String(e)).split("\n").find((l) => l.trim()) ?? "unknown error";

/** The routine's calls: the local triage token as a bearer, the way the command-line tools send it. */
export function routineApi(base: string, token: string, fetchFn: typeof fetch = fetch): RoutineApi {
  return {
    async call(method, route, body) {
      const res = await fetchFn(new URL(route, base), { method, headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
      const text = await res.text();
      let json: unknown = text;
      try {
        json = JSON.parse(text);
      } catch {
        // not JSON: keep the text
      }
      return { status: res.status, json };
    },
  };
}

async function settle(page: Page): Promise<void> {
  await page.evaluate(() => document.fonts.ready).catch(() => undefined);
  await page.waitForTimeout(700);
}

async function shoot(page: Page, file: string, size: { width: number; height: number }): Promise<void> {
  await page.setViewportSize(size);
  await settle(page);
  await page.screenshot({ path: file, type: "jpeg", quality: 82 });
}

export async function driveFlow(browser: Browser, base: string, token: string, flow: Flow, outDir: string, log: (s: string) => void): Promise<FlowResult> {
  const dir = path.join(outDir, flow.id);
  mkdirSync(dir, { recursive: true });
  const context: BrowserContext = await browser.newContext({ baseURL: base, viewport: PHONE, deviceScaleFactor: 2 });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  // The guide calls no outside service: a page that asks for one (map tiles, say) gets nothing, so the pictures are the same offline.
  await context.route(
    (url) => !/^(localhost|127\.0\.0\.1|[^.]+\.localhost)$/.test(url.hostname) && url.protocol.startsWith("http"),
    (route) => route.abort(),
  );
  // The preview's own developer bar is not the app: leave it out of the pictures.
  await context.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () => {
      const s = document.createElement("style");
      s.textContent = '[data-testid="dev-bar"]{display:none!important}';
      document.head.appendChild(s);
    });
  });
  const put = async (route: string, data: unknown) => {
    const res = await page.request.put(route, { data });
    if (!res.ok()) throw new Error(`${route} answered ${res.status()}`);
  };
  let role: Role | null = null;
  let day: string | null = null;
  const ctx: FlowContext = {
    page,
    base,
    as: async (r) => {
      await put("/api/dev/user", { email: ROLE_EMAIL[r] });
      role = r;
    },
    today: async (d) => {
      await put("/api/dev/today", { date: d });
      day = d;
    },
    routine: makeRoutine(base, token, routineApi(base, token).call),
    member: async (r, method, route, body) => {
      const res = await fetch(new URL(route, base), { method, headers: { "x-dev-user": ROLE_EMAIL[r], ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
      const text = await res.text();
      let json: unknown = text;
      try {
        json = JSON.parse(text);
      } catch {
        // not JSON
      }
      return { status: res.status, json };
    },
    remember: {},
  };

  const results: StepResult[] = [];
  for (const step of flow.steps) {
    const result: StepResult = { id: step.id, status: "driven" };
    try {
      if (step.as && step.as !== role) await ctx.as(step.as);
      if (step.day && step.day !== day) await ctx.today(step.day);
      if (step.action) await step.action(ctx);
      if (step.screenshot) {
        result.phone = `${step.id}-phone.jpg`;
        result.laptop = `${step.id}-laptop.jpg`;
        await shoot(page, path.join(dir, result.phone), PHONE);
        await shoot(page, path.join(dir, result.laptop), LAPTOP);
        await page.setViewportSize(PHONE);
      }
    } catch (e) {
      result.status = "not-driven";
      result.reason = firstLine(e);
      delete result.phone;
      delete result.laptop;
      await page.setViewportSize(PHONE).catch(() => undefined);
      // What the browser showed when it failed, for whoever fixes the flow (the page does not use it).
      await page.screenshot({ path: path.join(dir, `${step.id}-failed.png`) }).catch(() => undefined);
      log(`    could not drive "${step.id}": ${result.reason}`);
    }
    results.push(result);
  }
  await context.close();
  return { flow, steps: results };
}

export async function driveAll(base: string, token: string, flows: readonly Flow[], outDir: string, log: (s: string) => void): Promise<FlowResult[]> {
  const browser = await chromium.launch();
  try {
    const out: FlowResult[] = [];
    for (const flow of flows) {
      log(`  ${flow.title}`);
      out.push(await driveFlow(browser, base, token, flow, outDir, log));
    }
    return out;
  } finally {
    await browser.close();
  }
}

export type { Step };
