/**
 * Feature switches (roadmap O.11, decided 2026-12-15; docs/hosting/releases.md → Feature switches). A new feature, layout or design change merges
 * to `main` behind a switch that names the release it ships in. On a deployed app it stays off until that release (the version in
 * app/package.json, src/shared/release.ts) is out; a platform admin can turn it on for one trip early; the local preview has every
 * switch on. One release after the one it shipped in, the switch and the code paths it guards come out (switches.test.ts fails).
 *
 * The app reads a switch with `useSwitch(name)` (src/lib/switches.ts); the Worker with `switchOnForTrip` (worker/switches.ts). Both
 * come down to `switchOn` here.
 */
import { compareReleases, RELEASE_VERSION, releaseOf } from "./release";

export interface SwitchDef {
  /** The release it ships in, `MAJOR.MINOR` (`1.2`): from that release on it is on everywhere. */
  release: string;
  /** What it turns on, in a sentence for the operator (the trip's admin page lists it). Names no trip. */
  what: string;
}

export type SwitchList = Readonly<Record<string, SwitchDef>>;

/**
 * Every switch, by name (lower case, words joined by `-`). Add one with the feature it guards; remove it, and the old code path, once
 * the release after its own is out.
 */
export const SWITCHES = {
  "quiet-home": { release: "1.1", what: "Home before the trip in fewer boxes: only what waits for an answer is a card; the to-dos are a plain list of three, and Ideas and Forward a booking are one quiet strip." },
  "stop-rename": { release: "1.0", what: "Travelers can rename a stop they added to a day: a Rename entry in the stop's Change menu, with Undo." },
  "finish-by-hand": { release: "1.1", what: "Where no assistant runs, a trip owner closes an idea and marks a forwarded email as dealt with." },
  "document-change-note": { release: "1.1", what: "Whoever replaces a document's file can say what changed in one short line, which its readers see on the document." },
  "trip-assistant-choice": { release: "1.2", what: "A trip owner turns the assistant on or off for their own trip, in Settings and when the trip is made." },
  "past-days-open": { release: "1.2", what: "Any traveler can correct a day that has passed, during the trip and after it, unless a trip owner locks past days; an owner always can." },
  "day-in-place": { release: "1.2", what: "Travelers change a day on the day itself: its title and summary, and every stop, planned or added, at once and with Undo. A stop someone typed in has a kind they choose and a photo of its own. After Didn't go the app asks where you went instead, and a day shows who changed what." },
  "clear-pages": { release: "1.2", what: "Every page says less at once and every button looks like one: what a page is for is behind a ? beside its title, a fact is said once, details open on a tap, and a button that was bare text has an edge." },
  "page-words": { release: "1.2", what: "A trip whose places have names in a local script can show a word of its own in that script beside each page's title." },
} as const satisfies SwitchList;

/** A switch's name, as `useSwitch` takes it: only a declared switch, so removing one is a type error wherever it was still read. */
export type SwitchName = keyof typeof SWITCHES & string;

export const SWITCH_NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
export const SWITCH_RELEASE = /^\d+\.\d+$/;

export interface SwitchContext {
  /** The release this code is: RELEASE_VERSION, or another in a test. */
  release: string;
  /** A platform admin turned it on for this trip early (the shared table `trip_switches`). */
  tripEarly: boolean;
  /** The local preview (`devPanelAllowed`, worker/dev.ts): every switch is on. */
  preview: boolean;
}

/** Is the switch on? On in the preview, on for a trip it was turned on early for, else on once its release is out. An unknown name is off. */
export function switchOn(name: string, ctx: SwitchContext, list: SwitchList = SWITCHES): boolean {
  const def = Object.hasOwn(list, name) ? list[name] : undefined;
  if (!def) return false;
  if (ctx.preview || ctx.tripEarly) return true;
  return releasedFor(def, ctx.release);
}

/** Is the switch's release out in `release`? False when either is not a release number. */
export function releasedFor(def: SwitchDef, release: string = RELEASE_VERSION): boolean {
  const now = releaseOf(release);
  const at = releaseOf(def.release);
  return !!now && !!at && compareReleases(now, at) >= 0;
}

/** Every declared switch's state for one trip: `early` holds the names a platform admin turned on for it. */
export function switchStates(ctx: Omit<SwitchContext, "tripEarly"> & { early: ReadonlySet<string> }, list: SwitchList = SWITCHES): Record<string, boolean> {
  return Object.fromEntries(Object.keys(list).map((name) => [name, switchOn(name, { release: ctx.release, preview: ctx.preview, tripEarly: ctx.early.has(name) }, list)]));
}

/**
 * Is a switch from `shipped` more than one release behind `current`, so it must come out? Within a major, two minors later (a 1.1
 * switch at 1.3). Across a major, the new major's first release still keeps the previous major's switches, its second does not
 * (a 1.x switch at 2.1); two majors later, always.
 */
export function switchStale(shipped: string, current: string): boolean {
  const s = releaseOf(shipped);
  const c = releaseOf(current);
  if (!s || !c) return false;
  if (c.major === s.major) return c.minor - s.minor > 1;
  if (c.major === s.major + 1) return c.minor >= 1;
  return c.major > s.major + 1;
}

/** What is wrong with the declared switches, one sentence each: a bad name or release, no description, or a switch to remove. */
export function switchProblems(list: SwitchList = SWITCHES, current: string = RELEASE_VERSION): string[] {
  const problems: string[] = [];
  for (const [name, def] of Object.entries(list)) {
    if (!SWITCH_NAME.test(name)) problems.push(`Switch ${name}: a name is lower case words joined by "-"`);
    if (!SWITCH_RELEASE.test(def.release)) problems.push(`Switch ${name}: its release is MAJOR.MINOR, such as 1.2 (it is "${def.release}")`);
    if (!def.what.trim()) problems.push(`Switch ${name}: say what it turns on`);
    if (SWITCH_RELEASE.test(def.release) && switchStale(def.release, current)) problems.push(`Switch ${name} shipped in ${def.release}; remove it and the code paths it guards (docs/hosting/releases.md)`);
  }
  return problems;
}
