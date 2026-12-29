import type { ReactNode } from "react";
import { withAssistantName } from "@/components/AssistantName";
import { t } from "@/i18n";
import { ASSISTANT_DISPLAY_NAME } from "@/lib/assistant";
import { usePeople } from "@/lib/people";
import { planLookup } from "@/lib/plan-people";
import { ASSISTANT, nameForToken } from "@/shared/plan/people";

/**
 * Who wrote a proposal, as the start of its sub-line: "Robotita proposed this" (the name opens the sheet saying who Robotita is) or
 * "Blair proposed this". A proposal's `proposed_by` is an account id (or `triage`); the name is read from the roster now, so a rename shows
 * at once, and an id nobody knows reads "someone", never the id. A proposal made before the field existed says nothing about its author.
 *   <ProposedBy by={cs.proposed_by} date="3 Dec 2026" fallback="Proposal · 3 Dec 2026" />   // "Robotita proposed this · 3 Dec 2026"
 */
export function ProposedBy({ by, date, fallback }: { by: string | undefined; date: string; fallback: string }): ReactNode {
  const people = usePeople();
  if (!by) return fallback;
  const assistant = by === ASSISTANT;
  const known = assistant ? ASSISTANT_DISPLAY_NAME : nameForToken(by, planLookup(people.state?.people), "");
  const sentence = known ? t.collab.approval.proposedBy(known) : t.collab.approval.proposedBySomeone;
  return (
    <>
      {withAssistantName(sentence, assistant)} · {date}
    </>
  );
}
