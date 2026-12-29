/**
 * The shape of a flow in the field guide (roadmap O.5): one thing a person can do in the app, told step by step. A flow is data: the steps, each in
 * a lane, with the step's own words and, when the app can show it, a Playwright action and a screenshot taken after it.
 *
 * The four lanes are the four answers the guide gives to "what happens":
 *   person   what a person does
 *   app      what the app does at once
 *   routine  what the triage routine does on its next run (it does not run locally; `npm run guide` makes the same writes it makes, through the
 *            same Trip API, and says so on the page)
 *   result   what comes back to the people
 *
 * The words are documentation, in English, and name no trip: the guide is made from the fixture trip.
 */
import type { Page } from "@playwright/test";
import type { Routine } from "./routine";

export const LANES = ["person", "app", "routine", "result"] as const;
export type Lane = (typeof LANES)[number];

export const LANE_TITLES: Record<Lane, string> = {
  person: "A person",
  app: "The app",
  routine: "The routine, on its next run",
  result: "What comes back",
};

/** Who is signed in while a step runs: the fixture trip's three kinds of member (their accounts are the preview's, see roles in runtime.ts). */
export type Role = "owner" | "traveler" | "traveler-2" | "follower";

/** What an action can use while it runs. */
export interface FlowContext {
  page: Page;
  /** The preview's address, `http://localhost:<port>/`. The portal is at `portal.localhost` on the same port. */
  base: string;
  /** Signs the browser in as a kind of member, through the preview's own route (`PUT /api/dev/user`). */
  as: (role: Role) => Promise<void>;
  /** Sets the trip's day, through the preview's own route (`PUT /api/dev/today`). */
  today: (date: string) => Promise<void>;
  /** What the routine does: the Trip API with the local `TRIAGE_TOKEN`, and the `plan` tool it uses (scripts/guide/routine.ts). For the routine lane only. */
  routine: Routine;
  /** The Trip API as a signed-in member, for setting a scene up without a screenshot. */
  member: (role: Role, method: string, path: string, body?: unknown) => Promise<{ status: number; json: unknown }>;
  /** Keeps a value for a later step of the same flow (the id of what an earlier step made). */
  remember: Record<string, string>;
}

export interface RoutineApi {
  call: (method: string, path: string, body?: unknown) => Promise<{ status: number; json: unknown }>;
}

export interface Step {
  /** Short and unique in the flow: it names the screenshot files. */
  id: string;
  lane: Lane;
  /** The box in the diagram: a few words (up to 40 characters). */
  label: string;
  /** The step's words: plain, one to three sentences. */
  words: string;
  /** The kind of member signed in for this step's picture. Kept from the step before when left out. */
  as?: Role;
  /** The trip's day for this step (an ISO date); kept from the step before when left out. */
  day?: string;
  /** Does the step's work in the browser (a person's tap) or through the API (the routine's writes). */
  action?: (ctx: FlowContext) => Promise<void>;
  /** Takes a phone (390 px) and a laptop (1280 px) screenshot after the action. */
  screenshot?: boolean;
  /** What the picture is of, one phrase. Used as its caption. */
  caption?: string;
  /** Anything the page should say beside the step (a limit of the guide, not of the app). */
  note?: string;
}

export interface Flow {
  id: string;
  title: string;
  /** One or two sentences for the index. */
  summary: string;
  /** Who starts it, for the index. */
  who: string;
  steps: Step[];
}

const ID = /^[a-z][a-z0-9-]*$/;

/** Everything wrong with a flow, as sentences that say how to fix it. Empty when it is well formed. */
export function flowProblems(flow: Flow): string[] {
  const out: string[] = [];
  const at = `Flow "${flow.id}"`;
  if (!ID.test(flow.id)) out.push(`${at}: the id must be lower-case words joined by hyphens.`);
  if (!flow.title.trim()) out.push(`${at}: it needs a title.`);
  if (!flow.summary.trim()) out.push(`${at}: it needs a summary for the index.`);
  if (!flow.who.trim()) out.push(`${at}: it needs a "who", for the index.`);
  if (flow.steps.length === 0) out.push(`${at}: it has no steps.`);
  const seen = new Set<string>();
  for (const [i, s] of flow.steps.entries()) {
    const where = `${at}, step ${i + 1}${s.id ? ` ("${s.id}")` : ""}`;
    if (!ID.test(s.id ?? "")) out.push(`${where}: the id must be lower-case words joined by hyphens.`);
    else if (seen.has(s.id)) out.push(`${where}: the id is used twice in this flow.`);
    seen.add(s.id);
    if (!(LANES as readonly string[]).includes(s.lane)) out.push(`${where}: the lane must be one of ${LANES.join(", ")}.`);
    if (!s.words?.trim()) out.push(`${where}: it needs words.`);
    if (!s.label?.trim() || s.label.length > 40) out.push(`${where}: it needs a label for the diagram, of 40 characters or fewer.`);
    if (s.screenshot && !s.action) out.push(`${where}: a screenshot step needs an action that gets the browser to what the picture shows (page.goto is an action).`);
    if (s.screenshot && s.lane === "routine") out.push(`${where}: the routine does not run in the browser; show its result in the "result" lane after it.`);
    if (s.lane === "routine" && !s.action) out.push(`${where}: a routine step needs an action that makes the writes the routine makes.`);
  }
  return out;
}

