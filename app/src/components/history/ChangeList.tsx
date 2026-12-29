import { t } from "@/i18n";
import { author, describeChange, inTripTime, type PlanChange } from "@/lib/plan-history";
import { isAssistant } from "@/lib/assistant";
import { withAssistantName } from "../AssistantName";

/**
 * The change log's lines in plain words (lib/plan-history.ts describeChange): who, when in the trip's time, what changed field by field.
 * A change that was thrown away (a roll back or a discard made room) is marked, and still listed.
 */
export function ChangeList({ changes, label }: { changes: PlanChange[]; label: string }) {
  return (
    <ul aria-label={label} className="divide-y divide-line rounded-xl border border-line bg-card">
      {changes.map((c) => {
        const { headline, details } = describeChange(c);
        const when = inTripTime(c.at);
        return (
          <li key={c.id} className="px-4 py-3">
            <p className="text-sm font-medium text-ink">
              {headline}
              {c.discarded && <span className="ml-2 rounded-full bg-sunken px-2 py-0.5 text-xs font-normal text-ink-3">{t.history.discardedMark}</span>}
            </p>
            {details.length > 0 && (
              <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm text-ink-2">
                {details.map((d) => (
                  <li key={d} className="break-words">
                    {d}
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-1 text-xs text-ink-3">{withAssistantName(t.history.publishedBy(author(c), t.history.at(when.date, when.time)), isAssistant(c.by_id))}</p>
          </li>
        );
      })}
    </ul>
  );
}
