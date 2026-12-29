/**
 * Empty pages say the same two things whoever opens them (what will appear here, and at most one step), but the step is
 * the one THIS person can take (D.12): an owner, a traveler and a follower each get their own, and a follower is never
 * offered what they cannot do. One place chooses the role and the words; a page gives its three versions and renders
 * <RoleEmptyState /> (components/RoleEmptyState.tsx).
 */
import { usePeople, type PeopleApi } from "@/lib/people";

export type EmptyRole = "owner" | "traveler" | "follower";

/** What an empty page says. `step` is the label of the one thing to do next; a role with none has no `step`. */
export interface EmptyWords {
  title: string;
  body?: string;
  step?: string;
}
export type EmptyByRole = Record<EmptyRole, EmptyWords>;

/**
 * Owner (a trip administrator), traveler (can write to the plan) or follower (reads only). A traveler on a read-only trip
 * (an archived one) or someone previewing "View as family" is a follower here: nothing they are offered would be accepted.
 */
export function emptyRole(p: Pick<PeopleApi, "me" | "isFamily" | "isTraveler" | "readOnly">): EmptyRole {
  if (p.isFamily || !p.isTraveler || p.readOnly) return "follower";
  return p.me?.admin ? "owner" : "traveler";
}

export const useEmptyRole = (): EmptyRole => emptyRole(usePeople());
