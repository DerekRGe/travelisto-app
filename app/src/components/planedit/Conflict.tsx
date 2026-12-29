import { t } from "@/i18n";

export interface Difference {
  label: string;
  /** What the row says now. */
  now: string;
  /** What was typed. */
  mine: string;
}

/**
 * "Someone else changed this" (a 409): what the row says now beside what was typed, field by field, and the two ways on: save what
 * was typed over it, or take theirs and start again. Nothing the person typed is thrown away until they choose to.
 */
export function ConflictPanel({ differences, gone, onKeepMine, onTakeTheirs }: { differences: Difference[]; gone: boolean; onKeepMine: () => void; onTakeTheirs: () => void }) {
  return (
    <section role="alert" aria-label={t.planEdit.conflict.title} className="rounded-2xl border border-line-strong bg-card px-4 py-3">
      <h3 className="font-semibold text-ink">{t.planEdit.conflict.title}</h3>
      <p className="mt-1 text-sm text-ink-2">{t.planEdit.conflict.body}</p>
      {gone ? (
        <p className="mt-2 text-sm text-ink-2">{t.planEdit.conflict.gone}</p>
      ) : differences.length === 0 ? (
        <p className="mt-2 text-sm text-ink-3">{t.planEdit.conflict.same}</p>
      ) : (
        <dl className="mt-2 grid grid-cols-1 gap-2 text-sm">
          {differences.map((d) => (
            <div key={d.label} className="grid gap-0.5 sm:grid-cols-[10rem_1fr_1fr] sm:gap-2">
              <dt className="font-medium text-ink">{d.label}</dt>
              <dd className="min-w-0 break-words text-ink-2">
                <span className="text-ink-3">{t.planEdit.conflict.theirs}: </span>
                {d.now || "–"}
              </dd>
              <dd className="min-w-0 break-words text-ink-2">
                <span className="text-ink-3">{t.planEdit.conflict.mine}: </span>
                {d.mine || "–"}
              </dd>
            </div>
          ))}
        </dl>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" onClick={onKeepMine} className="btn btn-primary btn-sm">
          {t.planEdit.conflict.keepMine}
        </button>
        {!gone && (
          <button type="button" onClick={onTakeTheirs} className="btn btn-secondary btn-sm">
            {t.planEdit.conflict.takeTheirs}
          </button>
        )}
      </div>
    </section>
  );
}
