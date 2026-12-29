/**
 * People in the plan, in the app (roadmap 3.11). The published plan names a person by account id (src/shared/plan/people.ts); the roster the app already
 * has (`people` in /api/state, with the name each id is shown under now) turns ids into names where they are shown, so a rename needs no republish.
 *
 *   const lookup = planLookup(people.state?.people);
 *   withPlanNames(content, lookup, t.common.someone)   // a leg's travelers, a stop's group, a row's suggested_by, a tip's added_by as names
 *   isForPerson(task.who, myId)                        // a prepare task's `who` is compared by id, never by name
 *
 * Followers have no roster: the Worker serves them the two fields their file carries already as names (worker/assets.ts, src/shared/family-plan.ts).
 * An id nobody knows shows as "someone", never as the id.
 */
import { ALL, ASSISTANT, GROUP, includesPerson, type NameLookup, nameForToken, nameText, peopleIn } from "@/shared/plan/people";
import type { ContentBundle } from "@/shared/schema";
import { ASSISTANT_DISPLAY_NAME } from "./assistant";

/** What the plan calls the planner (the assistant, src/lib/assistant.ts): the name shown for a row `triage` suggested. */
export const ASSISTANT_NAME = ASSISTANT_DISPLAY_NAME;

type PeopleMap = Record<string, { name: string }> | undefined;

/** The name an id is shown under now, from the state's `people` (members, and people who left under the name they had). */
export const planLookup = (people: PeopleMap): NameLookup => (id) => people?.[id]?.name;

/** The names the plan's `suggested_by` and `added_by` hold, for the screens that show or match a name: `triage` is the planner. */
const byName = (v: string | undefined, field: "suggested_by" | "added_by", lookup: NameLookup, someone: string) => (v === undefined ? v : v === ASSISTANT ? ASSISTANT_NAME : nameText(v, field, lookup, someone));

const ITEM_GROUPS = ["destinations", "hotels", "restaurants", "shopping", "experiences", "transport", "places"] as const;

/**
 * The plan with the people it names shown by name: a leg's `travelers` ("all", "Blair, Casey"), a stop's `group`, a row's `suggested_by`, a tip's `added_by`.
 * Beside the names a leg gets `traveler_ids` and a stop `group_ids`, the same people as account ids: comparisons use those, names are for showing.
 * The ids stay in the published file; this is a view made per render from the current roster. A prepare task's `who` is left as ids (it is compared by id).
 */
export function withPlanNames(content: ContentBundle, lookup: NameLookup, someone: string): ContentBundle {
  const out: ContentBundle = { ...content };
  const rows = out as unknown as Record<string, Record<string, unknown>[]>;
  for (const g of ITEM_GROUPS) {
    const list = content[g] as unknown as Record<string, unknown>[] | undefined;
    if (!list?.some((r) => typeof r.suggested_by === "string" || typeof r.travelers === "string")) continue;
    rows[g] = list.map((r) => ({
      ...r,
      ...(typeof r.suggested_by === "string" ? { suggested_by: byName(r.suggested_by, "suggested_by", lookup, someone) } : {}),
      ...(typeof r.travelers === "string" ? { travelers: nameText(r.travelers, "travelers", lookup, someone), ...(peopleIn(r.travelers, "travelers").length ? { traveler_ids: peopleIn(r.travelers, "travelers") } : {}) } : {}),
    }));
  }
  if (content.prepTips?.some((x) => typeof x.added_by === "string")) out.prepTips = content.prepTips.map((x) => (typeof x.added_by === "string" ? { ...x, added_by: byName(x.added_by, "added_by", lookup, someone) } : x));
  if (content.days?.some((d) => d.stops.some((s) => typeof s.group === "string")))
    out.days = content.days.map((d) => (d.stops.some((s) => typeof s.group === "string") ? { ...d, stops: d.stops.map((s) => (typeof s.group === "string" ? { ...s, group: nameText(s.group, "group", lookup, someone), group_ids: peopleIn(s.group, "group") } : s)) } : d));
  // An uploaded photo's `uploaded_by` (roadmap O.9): the uploader's name, which its credit shows.
  if (content.images && Object.values(content.images).some((i) => i.uploaded_by))
    out.images = Object.fromEntries(Object.entries(content.images).map(([id, i]) => [id, i.uploaded_by ? { ...i, uploaded_by: nameForToken(i.uploaded_by, lookup, someone) } : i]));
  return out;
}

/** Is this a prepare task's `who` that includes this person? `all` and `group` are everyone's. By id. */
export const isForPerson = (who: string, id: string | null | undefined): boolean => who === ALL || who === GROUP || includesPerson(who, id);
