import { withAssistantName } from "@/components/AssistantName";
import { t } from "@/i18n";
import { ASSISTANT_DISPLAY_NAME, noAssistant } from "@/lib/assistant";
import { useOptionalPeople } from "@/lib/people";

/**
 * The one sentence that says what approving a proposal does and when anyone sees it (`t.collab.reachesPlan`). Approvals shows it; Edit plan does not (no proposal is in view there, Q.22).
 * Never copy it into another string.
 *   <ReachesPlan className="mb-5 text-sm text-ink-3" />
 */
export function ReachesPlan({ className }: { className?: string }) {
  if (noAssistant(useOptionalPeople()?.state?.triage)) return <div className={className}>{t.byHand.reachesPlan}</div>;
  // A div, not a p: the assistant's name opens a dialog, which may not sit inside a paragraph.
  return <div className={className}>{withAssistantName(t.collab.reachesPlan(ASSISTANT_DISPLAY_NAME), true)}</div>;
}
