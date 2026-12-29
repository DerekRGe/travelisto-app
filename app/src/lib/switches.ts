/**
 * Feature switches in the app (roadmap O.11; src/shared/switches.ts). A page or component that adds a feature behind a switch reads it with
 * `useSwitch("name")` and shows the old way when it is off:
 *
 *   const newMap = useSwitch("route-map-v2");
 *   return newMap ? <RouteMapV2 /> : <RouteMap />;
 *
 * The states come from the Worker with the signed-in person (`/api/me` → `switches`): the release, the trip's early switches and the local
 * preview are all decided there. Before that answer, or from an older Worker without it, a switch is on only once its release is out.
 */
import { useOptionalPeople } from "@/lib/people";
import { RELEASE_VERSION } from "@/shared/release";
import { type SwitchList, type SwitchName, SWITCHES, switchOn } from "@/shared/switches";

/** A switch's state from the Worker's answer when it has one, else from the release alone. */
export function switchFromStates(name: string, states: Readonly<Record<string, boolean>> | undefined, list: SwitchList = SWITCHES, release: string = RELEASE_VERSION): boolean {
  if (!Object.hasOwn(list, name)) return false;
  if (states && Object.hasOwn(states, name)) return states[name] === true;
  return switchOn(name, { release, tripEarly: false, preview: false }, list);
}

/** Is this feature switch on for this trip? */
export function useSwitch(name: SwitchName): boolean {
  return switchFromStates(name, useOptionalPeople()?.viewer?.switches);
}
