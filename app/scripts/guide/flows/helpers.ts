/**
 * What more than one flow needs: the days the fixture trip's four phases are shown on, how to open the Add sheet, and the routine's habitual
 * writes. The fixture trip runs 16 to 14 February 2027 (fixtures/trips/lisbon-porto/trip.json); a day is chosen with the preview's own `PUT /api/dev/today`.
 */
import type { Locator, Page } from "@playwright/test";
import type { FlowContext } from "../flow";

/** A day in each phase of the fixture trip (src/lib/phase.ts: planning, the final week, on the trip, after it). */
export const DAYS = { planning: "2026-12-03", finalWeek: "2027-02-03", onTrip: "2027-02-10", after: "2027-02-17" } as const;

/** The round Add button on a phone, the sidebar's Add on a laptop: one name for both. */
export const openAddSheet = async (page: Page): Promise<void> => {
  await page.getByRole("button", { name: "Add to the trip" }).locator("visible=true").click();
  await page.getByRole("dialog", { name: "Add" }).waitFor();
};

/** Goes to a page of the trip and waits for its heading. */
export const open = async (page: Page, route: string): Promise<void> => {
  await page.goto(route);
  await page.locator("main h1, main h2").first().waitFor();
};

/** The id of the idea with this title, from the state a member reads (the routine's pending list holds the same ids). */
export async function ideaId(ctx: FlowContext, title: string): Promise<string> {
  const state = await ctx.member("traveler", "GET", "/api/state");
  const found = ((state.json as { backlog?: { id: string; title: string }[] }).backlog ?? []).find((b) => b.title === title || b.title.startsWith(title));
  if (!found) throw new Error(`the idea "${title}" is not in the trip's ideas`);
  return found.id;
}

/** `POST /api/triage/ack` the way the routine acknowledges ideas. Throws with the server's words when it refuses. */
export async function ack(ctx: FlowContext, body: unknown): Promise<void> {
  const res = await ctx.routine.call("POST", "/api/triage/ack", body);
  if (res.status >= 300) throw new Error(`the acknowledgement was refused (${res.status}): ${JSON.stringify(res.json).slice(0, 200)}`);
}

/** Publishes the draft plan, as the routine does at the end of a run for small changes. */
export async function publish(ctx: FlowContext, summary: string): Promise<void> {
  const res = await ctx.routine.call("POST", "/api/triage/plan/publish", { summary });
  if (res.status >= 300) throw new Error(`the publish was refused (${res.status}): ${JSON.stringify(res.json).slice(0, 300)}`);
}

/** Scrolls what the picture is about to the middle of the screen, so a phone picture shows it and not the top of a long page. */
export const centre = async (what: Locator): Promise<void> => {
  await what.waitFor();
  await what.evaluate((el) => el.scrollIntoView({ block: "center" }));
};

/** Opens every "Other options" fold on an Explore list (suggested options sit in them until chosen). */
export const openOptions = async (page: Page): Promise<void> => {
  await page.getByText(/^Other options/).first().waitFor();
  for (const b of await page.getByText(/^Other options/).all()) await b.click();
};
