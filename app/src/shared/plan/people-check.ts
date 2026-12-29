/**
 * The person fields of a whole plan source, checked against a roster (roadmap 3.11): the build's cross-check (`buildPlan`'s `people` option) and the
 * door for a whole plan (`PUT /api/plan/source`). One sentence per problem, the same one the single-row write routes use (./people.ts).
 */
import { dayPeopleProblems, type RecordKind, recordMembershipProblems, recordPeopleProblems } from "./people";
import type { CsvTable, PlanSource } from "./source";

/**
 * Every problem of every person field. `membershipOnly`: leave the shape to the schema (the build reports it with its row), and say only who is not on the trip.
 * `isMember` knows each id of the roster, members and people who left; a placeholder (`ghost:<name>`) is always accepted.
 */
export function planPeopleProblems(source: PlanSource, isMember: (id: string) => boolean, membershipOnly = false): string[] {
  const out: string[] = [];
  const tables: [CsvTable, RecordKind][] = [
    ...(["destinations", "hotels", "restaurants", "shopping", "experiences", "places"] as const).map((c): [CsvTable, RecordKind] => [source.items[c], "item"]),
    [source.items.transport, "transport"],
    [source.prepTasks, "prepTask"],
    [source.prepTips, "prepTip"],
  ];
  for (const [table, kind] of tables)
    table.rows.forEach((row, i) => {
      const found = membershipOnly ? recordMembershipProblems(kind, row, isMember) : recordPeopleProblems(kind, row, isMember);
      for (const m of found) out.push(`${table.file}:${i + 2} (${row.id ?? "?"}): ${m}`);
    });
  for (const { name, data } of source.days) for (const m of dayPeopleProblems((data as { stops?: unknown }).stops, isMember, membershipOnly)) out.push(`itinerary/days/${name}: ${m}`);
  return out;
}
