/**
 * Rows of the draft that still name people by display name (a plan stored before ids, or an older version restored into the draft), for the
 * trip's owner: the check refuses them, so the plan cannot be published until they are converted. The Worker converts what it can decide
 * (`POST /api/plan/draft/people`, never guessing) and lists the rest to fix by hand. A routine run does not rewrite them (trip-triage skill).
 * Shown only when there is something to say.
 */
import { useEffect, useState } from "react";
import { t } from "@/i18n";
import { api } from "@/lib/people-api";
import { toast } from "@/lib/toast";

interface Undecided {
  where: string;
  field: string;
  name: string;
}
interface PeopleReport {
  converted: number;
  ambiguous: Undecided[];
  unmatched: Undecided[];
}

export function PeopleNamesCard({ onConverted }: { onConverted: () => void }) {
  const tx = t.planEdit.peopleNames;
  const [report, setReport] = useState<PeopleReport | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    api<PeopleReport>("POST", "/api/plan/draft/people", {})
      .then((r) => live && setReport(r))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  if (!report) return null;
  const byHand = [...report.ambiguous, ...report.unmatched];
  if (report.converted === 0 && byHand.length === 0) return null;

  const convert = async () => {
    setBusy(true);
    try {
      const r = await api<PeopleReport>("POST", "/api/plan/draft/people", { apply: true });
      toast.success(tx.done(r.converted));
      setReport({ ...r, converted: 0 });
      onConverted();
    } catch {
      toast.error(tx.failed);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label={tx.title} className="card mb-5 grid gap-2 p-4">
      <h2 className="text-base font-medium text-ink">{tx.title}</h2>
      <p className="text-sm text-ink-2">{tx.body}</p>
      {report.converted > 0 && <p className="text-sm text-ink-2">{tx.canConvert(report.converted)}</p>}
      {byHand.length > 0 && (
        <>
          <p className="text-sm text-ink-2">{tx.byHand}</p>
          <ul className="list-disc pl-5 text-sm text-ink-3">
            {byHand.map((u) => (
              <li key={`${u.where}|${u.field}|${u.name}`}>{tx.line(u.where, u.field, u.name)}</li>
            ))}
          </ul>
        </>
      )}
      {report.converted > 0 && (
        <div>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={convert}>
            {tx.convert(report.converted)}
          </button>
        </div>
      )}
    </section>
  );
}
