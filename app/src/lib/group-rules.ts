/**
 * The group's rules as this phone knows them (src/shared/group-rules.ts): from /api/state, else /api/me (both cached,
 * so they hold offline), else the trip settings' defaults. the trip owner changes them in Settings → Group rules.
 *
 *   const { proposal_rule, stop_edits } = useGroupRules();
 */
import { type GroupRules, groupRulesOf } from "@/shared/group-rules";
import { usePeople } from "./people";

export function useGroupRules(): GroupRules {
  const people = usePeople();
  return groupRulesOf(people.state, people.viewer);
}

/** Pick the words for a rule: `byRule(rule, { majority, "no-objection": …, everyone })`. */
export const byRule = <T>(rule: GroupRules["proposal_rule"], words: Record<GroupRules["proposal_rule"], T>): T => words[rule];
