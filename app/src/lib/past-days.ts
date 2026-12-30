/**
 * Which past days the person looking may change (pastDaysFor in src/shared/group-rules.ts): the group rule, whether they own the
 * trip, and the switch `past-days-open`. For `editableNow` and `moveTargets`; the Worker decides the same way (worker/stop-edits.ts).
 */
import { type PastDays, pastDaysFor } from "@/shared/group-rules";
import { useGroupRules } from "./group-rules";
import { usePeople } from "./people";
import { useSwitch } from "./switches";

export function usePastDays(): PastDays {
  const people = usePeople();
  const rules = useGroupRules();
  return pastDaysFor(rules, people.viewer?.admin, useSwitch("past-days-open"));
}
