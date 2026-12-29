import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { serverCount, serverIndex, serverPort } from "./servers";

// The whole of "each worker has its own database" rests on this (e2e/servers.ts): if a Playwright upgrade stops giving a worker
// its index before it loads the config, every worker would quietly share the first server again.
test("this worker's journeys go to its own server", async ({ baseURL, request }, info) => {
  expect(serverIndex()).toBe(info.parallelIndex % serverCount());
  expect(Number(new URL(baseURL!).port)).toBe(serverPort(info.parallelIndex % serverCount()));
  expect(info.project.use.baseURL).toBe(baseURL);
  expect((await request.get("/api/health")).ok()).toBe(true);
});

test("a spend saved through one server is not in another server's database", async ({ request }) => {
  const headers = { "x-dev-user": "alex@example.com" };
  const at = (i: number) => `http://127.0.0.1:${serverPort(i)}`;
  const spends = async (i: number) => ((await (await request.get(`${at(i)}/api/state`, { headers })).json()) as { expenses: { id: string; version: number }[] }).expenses;
  const id = `ex-${Math.random().toString(36).slice(2, 14).padEnd(6, "0")}`;
  const made = await request.put(`${at(0)}/api/expenses/${id}`, { headers, data: { kind: "expense", paid_by: "Alex", amount: 1, currency: "EUR", description: `One server only ${Date.now()}`, category: "food", date: "2027-02-09", split: ["Alex"] } });
  expect(made.status()).toBe(200);
  try {
    expect((await spends(0)).some((e) => e.id === id)).toBe(true);
    // With one server (E2E_WORKERS=1, the dev-server mode, CI) there is no other database to look in.
    for (let i = 1; i < serverCount(); i++) expect((await spends(i)).some((e) => e.id === id), `server ${i}`).toBe(false);
  } finally {
    const row = (await spends(0)).find((e) => e.id === id);
    if (row) await request.delete(`${at(0)}/api/expenses/${id}`, { headers: { ...headers, "x-expense-base-version": String(row.version) } });
  }
});

test("the run's build did not become the build a deploy would ship", () => {
  // e2e/serve-built.ts puts wrangler's deploy pointer back after its build. Absent is fine: nothing was built for a deploy here.
  const pointer = resolve(import.meta.dirname, "../.wrangler/deploy/config.json");
  expect(existsSync(pointer) ? readFileSync(pointer, "utf8") : "").not.toContain(".e2e");
});
