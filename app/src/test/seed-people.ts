/**
 * The sample accounts every local and test run signs in as, as rows in the SAME tables production uses (`user`,
 * `trip_members`, `account_grants`): the Worker test harness, the browser suite (e2e/prepare.ts), the built-artifact smoke
 * suite and the local seed (scripts/trip-seed.ts) all seed from here. The `x-dev-user` header and the `dev_user` cookie only
 * choose WHICH of these accounts a local request is signed in as (worker/dev.ts); membership, role and grants are read from
 * the tables like any other request. Pure strings, no Node imports: the workerd test project uses it too.
 *
 * The names are the fixture trip's travelers (fixtures/trips/lisbon-porto/trip.json): Alex, Blair, Casey, and a follower, Mum.
 */
export interface SeedPerson {
  id: string;
  email: string;
  /** The display name on every seeded trip. */
  name: string;
  /** null: an account that is on no trip (a signed-in stranger: the refusal tests). */
  role: "owner" | "traveler" | "follower" | null;
  grants: readonly ("platform.admin" | "trips.create")[];
}

export const SEED_PEOPLE: readonly SeedPerson[] = [
  { id: "seed-alex", email: "alex@example.com", name: "Alex", role: "owner", grants: ["platform.admin", "trips.create"] },
  { id: "seed-blair", email: "blair@example.com", name: "Blair", role: "traveler", grants: [] },
  { id: "seed-casey", email: "casey@example.com", name: "Casey", role: "traveler", grants: [] },
  { id: "seed-mum", email: "mum@example.com", name: "Mum", role: "follower", grants: [] },
  // Accounts with no membership anywhere: real people with a valid sign-in who are not on the trip.
  { id: "seed-stranger", email: "stranger@example.com", name: "Stranger", role: null, grants: [] },
  { id: "seed-outsider", email: "outsider@example.com", name: "Outsider", role: null, grants: [] },
  { id: "seed-someone", email: "someone@example.com", name: "Someone", role: null, grants: [] },
];

/**
 * The local preview's platform admin (roadmap O.3): an account with the platform grant and no place on any trip, so the preview has one
 * account for each kind of access (owner, traveler, follower, platform admin, not a member). Only `npm run db:local` seeds it, so no test counts it.
 */
export const PREVIEW_ADMIN: SeedPerson = { id: "seed-admin", email: "admin@example.com", name: "Morgan", role: null, grants: ["platform.admin"] };

const AT = "2026-01-01T00:00:00.000Z";
const q = (s: string) => `'${s.replaceAll("'", "''")}'`;

/** One statement per row: the accounts, their grants, and a membership in each of `tripIds` (the trips must exist already). */
export function seedPeopleStatements(tripIds: readonly string[], people: readonly SeedPerson[] = SEED_PEOPLE): string[] {
  return [
    ...people.map((p) => `INSERT INTO "user" (id,name,email,emailVerified,createdAt,updatedAt) VALUES (${q(p.id)},${q(p.name)},${q(p.email)},1,${q(AT)},${q(AT)})`),
    ...people.flatMap((p) => p.grants.map((g) => `INSERT INTO account_grants (user_id,"grant",max_trips,granted_by,created_at) VALUES (${q(p.id)},${q(g)},NULL,NULL,${q(AT)})`)),
    ...seedMembershipStatements(tripIds, people),
  ];
}

/** The same as one SQL text, for the files the browser and smoke suites feed to `wrangler d1 execute`. */
export const seedPeopleSql = (tripIds: readonly string[]): string => `${seedPeopleStatements(tripIds).join(";\n")};\n`;

/** Just the memberships of the seeded accounts in more trips (a second trip added after the accounts exist). */
export function seedMembershipStatements(tripIds: readonly string[], people: readonly SeedPerson[] = SEED_PEOPLE): string[] {
  return tripIds.flatMap((t) =>
    people.flatMap((p) => (p.role === null ? [] : [`INSERT OR IGNORE INTO trip_members (trip_id,user_id,role,display_name,created_at,added_by) VALUES (${q(t)},${q(p.id)},${q(p.role)},${q(p.name)},${q(AT)},NULL)`])),
  );
}
