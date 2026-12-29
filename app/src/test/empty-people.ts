/**
 * Test helper for the empty-state tests (D.12): the bits of `usePeople()` that decide a role (lib/empty-role.ts), for each of the
 * three roles a person can have, so one test can render a page as the owner, as a traveler and as a follower.
 *
 *   vi.mock("@/lib/people", () => ({ usePeople: () => emptyPeople(role.value), useOptionalPeople: () => emptyPeople(role.value) }));
 */
import type { EmptyRole } from "../lib/empty-role";
import type { PeopleData } from "./typed-mocks";

export const EMPTY_ROLES: readonly EmptyRole[] = ["owner", "traveler", "follower"];

export function emptyPeople(role: EmptyRole) {
  const follower = role === "follower";
  return {
    isFamily: follower,
    isTraveler: !follower,
    readOnly: follower,
    canWrite: !follower,
    me: follower ? null : { id: "u1", name: "Alex", email: "alex@example.com", travelers: ["Alex"], admin: role === "owner" },
    viewer: { id: "u1", name: "Alex", email: "alex@example.com", role: follower ? ("family" as const) : ("traveler" as const) },
    accountGeneration: 1,
    connection: "online" as const,
    refresh: async () => {},
    state: { backlog: [] as NonNullable<PeopleData["state"]>["backlog"] },
    stopOrders: new Map(),
    stopEdits: [],
    stopOutcomes: new Map(),
  } satisfies PeopleData;
}
