/**
 * Feature switches in the Worker (roadmap O.11; src/shared/switches.ts, docs/hosting/releases.md → Feature switches).
 *
 * - A trip's switch states ride `/api/me` (`switches`, worker/state.ts), so the app has them with the person it already loads.
 * - Worker code asks `switchOnForTrip(c, name)`.
 * - The local preview (`devPanelAllowed`, worker/dev.ts) has every switch on; a deployed Worker never passes that test.
 * - A platform admin turns a switch on for one trip before its release, and off again, under /api/admin/ (gated by
 *   `requirePlatformAdmin`, worker/admin-trip-db.ts; the routes are in worker/admin-trips.ts): one row in the shared table `trip_switches` (migration 0104), recorded as an
 *   admin change with the switch's name. A row for a switch no longer declared is ignored.
 */
import type { AdminTripSwitch } from "../src/shared/portal";
import { RELEASE_VERSION } from "../src/shared/release";
import { releasedFor, type SwitchList, SWITCHES, switchStates } from "../src/shared/switches";
import { assistantOf } from "../src/shared/assistants";
import { devPanelAllowed } from "./dev";
import type { Ctx, Env } from "./env";
import { log } from "./log";
import { currentTripId } from "./trip-context";

/** The switch names a platform admin turned on early for one trip. Read only when some switch is still waiting for its release. */
export async function earlySwitches(env: Pick<Env, "DB">, tripId: string, list: SwitchList = SWITCHES, release: string = RELEASE_VERSION): Promise<Set<string>> {
  if (Object.values(list).every((d) => releasedFor(d, release))) return new Set();
  const rows = await env.DB.prepare("SELECT name FROM trip_switches WHERE trip_id=?").bind(tripId).all<{ name: string }>();
  return new Set(rows.results.map((r) => r.name).filter((n) => Object.hasOwn(list, n)));
}

/**
 * Every declared switch's state for a trip, as `/api/me` serves it. In the local preview everything is on and nothing is read. A failed
 * read leaves the early switches off (the release still counts): this must never fail the identity check the app trusts.
 */
export async function tripSwitchStates(env: Pick<Env, "DB" | "DEV_USER_EMAIL" | "COOKIE_DOMAIN" | "DEV_PANEL">, url: URL, tripId: string | undefined, list: SwitchList = SWITCHES, release: string = RELEASE_VERSION): Promise<Record<string, boolean>> {
  const preview = devPanelAllowed(env, url);
  let early = new Set<string>();
  if (!preview && tripId) {
    try {
      early = await earlySwitches(env, tripId, list, release);
    } catch (e) {
      log.warn("db.read_degraded", { part: "switches" }, { err: e });
    }
  }
  return switchStates({ release, preview, early }, list);
}

/** Is this switch on for the trip of this request? For Worker code that guards a feature's route or behaviour. */
export async function switchOnForTrip(c: Ctx, name: string, list: SwitchList = SWITCHES): Promise<boolean> {
  return (await tripSwitchStates(c.env, new URL(c.req.url), currentTripId(), list))[name] === true;
}

/**
 * Does the new-trip form ask whether the trip uses the assistant (roadmap G.11)? The host must have one, and the feature switch be
 * on for a trip that does not exist yet: its release is out, or this is the local preview.
 */
export async function offersAssistantChoice(env: Pick<Env, "ASSISTANT" | "DB" | "DEV_USER_EMAIL" | "COOKIE_DOMAIN" | "DEV_PANEL">, url: URL): Promise<boolean> {
  return assistantOf(env.ASSISTANT) !== null && (await tripSwitchStates(env, url, undefined))["trip-assistant-choice"] === true;
}

/** The trip's admin page's list (AdminTripDetail.switches): every declared switch, as it is on that trip on a deployed app. */
export async function adminTripSwitches(env: Pick<Env, "DB">, tripId: string, list: SwitchList = SWITCHES, release: string = RELEASE_VERSION): Promise<AdminTripSwitch[]> {
  const names = Object.keys(list);
  if (!names.length) return [];
  const rows = await env.DB.prepare("SELECT name FROM trip_switches WHERE trip_id=?").bind(tripId).all<{ name: string }>();
  const early = new Set(rows.results.map((r) => r.name));
  return names.map((name) => {
    const def = list[name];
    const released = releasedFor(def, release);
    return { name, what: def.what, release: def.release, released, early: early.has(name), on: released || early.has(name) };
  });
}
