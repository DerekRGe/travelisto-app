/** The indexes of migration 0110 are the ones SQLite picks for the questions they were added for: an index nothing uses only costs writes. */
import { afterAll, beforeAll, expect, it } from "vitest";
import { createHarness, type Harness } from "./test-harness";

let h: Harness;
beforeAll(async () => void (h = await createHarness()), 60_000);
afterAll(() => h.dispose());

it.each([
  ["the draft's count", "SELECT COUNT(*) AS unpublished, COALESCE(MAX(id), 0) AS last FROM plan_changes WHERE version IS NULL", "plan_changes_unpublished"],
  ["a publish's stamp", "UPDATE plan_changes SET version=1 WHERE version IS NULL AND id<=5", "plan_changes_unpublished"],
  ["how many were sent to a person today", "SELECT COUNT(*) AS n FROM notify_log WHERE user_id='u' AND status='sent' AND sent_at>='2027'", "notify_log_sent"],
  ["old run writes", "DELETE FROM run_writes WHERE at<'2027'", "run_writes_at"],
])("%s", async (_what, sql, index) => {
  const plan = (await h.tripDb.prepare(`EXPLAIN QUERY PLAN ${sql}`).all<{ detail: string }>()).results.map((r) => r.detail).join("; ");
  expect(plan).toContain(index);
});
