import { Link } from "react-router";
import { withAssistantName } from "@/components/AssistantName";
import { t } from "@/i18n";
import { ASSISTANT_DISPLAY_NAME, noAssistant } from "@/lib/assistant";
import { useOptionalPeople } from "@/lib/people";
import { editHref } from "@/lib/plan-links";

/**
 * A new trip's Edit plan: where to begin. `kickoffWaiting`: the trip has its profile and the assistant has not drafted a first outline
 * yet (`triage.kickoff_waiting`, roadmap O.10g), so the card says it waits and the way to start by hand is the button above it. Without
 * that, it points to the profile, which is what the assistant drafts from.
 */
export function FirstStep({ kickoffWaiting }: { kickoffWaiting: boolean }) {
  const f = t.planEdit.firstStep;
  const byHand = noAssistant(useOptionalPeople()?.state?.triage);
  return (
    <section className="card mb-2 flex flex-col gap-3 p-4 sm:p-5" aria-labelledby="first-step">
      <h2 id="first-step" className="font-display text-xl font-medium text-ink">
        {f.title}
      </h2>
      <p className="text-sm text-ink-3">{f.body}</p>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Link to={editHref("destinations", "")} className="btn btn-primary">
          {f.add}
        </Link>
        {!kickoffWaiting && (
          <Link to="/profile" className="hit text-sm font-medium text-accent underline underline-offset-2">
            {byHand ? t.byHand.firstStep : f.profile(ASSISTANT_DISPLAY_NAME)}
          </Link>
        )}
      </div>
      {kickoffWaiting && (
        <p data-kickoff-waiting className="rounded-lg bg-highlight-soft px-3 py-2 text-sm text-ink-2">
          {withAssistantName(f.waiting(ASSISTANT_DISPLAY_NAME), true)}
        </p>
      )}
    </section>
  );
}
