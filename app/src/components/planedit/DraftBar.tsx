import { CircleAlert, CircleCheck, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { t } from "@/i18n";
import { reloadPlan } from "@/lib/content";
import { ApiError } from "@/lib/people-api";
import { usePeople } from "@/lib/people";
import { checkDraft, publishDraft, useDraft } from "@/lib/plan-draft";
import { explain } from "@/lib/plan-check";
import { editHref } from "@/lib/plan-links";
import { rowName } from "@/lib/plan-names";
import { toast } from "@/lib/toast";
import type { PlanSource } from "@/shared/plan/source";
import { Dialog, DialogCancel } from "../Dialog";

interface Report {
  errors: string[];
  warnings: string[];
  /** Said by a refused publish: nothing was published. */
  refused?: boolean;
  /** A check with nothing to say. */
  ok?: boolean;
}

/** One line of a check: where it is (a link to the row's form) and what is wrong, in words. */
function Finding({ message, source, budgetIds, tone }: { message: string; source: PlanSource; budgetIds: readonly string[]; tone: "error" | "warning" }) {
  const found = explain(message, source, budgetIds);
  const plain = plainText(found.text);
  const place = found.at ? placeName(found.at.coll, found.at.key, source, budgetIds) : "";
  return (
    <li className="flex items-start gap-2 py-1.5">
      {tone === "error" ? <CircleAlert size={16} className="mt-0.5 shrink-0 text-ink" aria-hidden /> : <TriangleAlert size={16} className="mt-0.5 shrink-0 text-ink-3" aria-hidden />}
      <p className="min-w-0 flex-1 text-sm leading-snug text-ink">
        {place && <span className="font-semibold">{place}: </span>}
        {plain}
        {found.at && (
          <>
            {" "}
            <Link to={editHref(found.at.coll, found.at.key)} state={{ whole: true }} className="hit font-medium text-accent underline underline-offset-2">
              {t.planEdit.check.open}
              <span className="sr-only"> {place}</span>
            </Link>
          </>
        )}
      </p>
    </li>
  );
}

function placeName(coll: string, key: string, source: PlanSource, budgetIds: readonly string[]): string {
  if (coll === "days") return t.planEdit.check.day(key);
  const row = (() => {
    if (coll === "budget") return source.budget.rows[budgetIds.indexOf(key)];
    const list = coll === "prep-tasks" ? source.prepTasks.rows : coll === "prep-tips" ? source.prepTips.rows : coll === "images" ? source.images.rows : (source.items as Record<string, { rows: Record<string, string>[] }>)[coll]?.rows;
    return list?.find((r) => r.id === key);
  })();
  const name = row ? rowName(row, coll as never) : key;
  return `${t.planEdit.collections[coll] ?? coll} · ${name}`;
}

/** The few messages the builder writes in file terms, said plainly. */
function plainText(text: string): string {
  const stop = text.match(/^stop "(.*)" refs unknown id "(.*)"$/s);
  if (stop) return t.planEdit.check.unknownRef(stop[1], stop[2]);
  const hotel = text.match(/^overnight "(.*)" is not a hotel id/s);
  if (hotel) return t.planEdit.check.notHotel(hotel[1]);
  return text;
}

/**
 * The bar over every edit screen: how many changes are not published, Check (the same checks a publish makes, nothing saved) and
 * Publish. Nothing publishes by itself. After a publish the app reads the plan again, so every page shows the change at once.
 */
export function DraftBar() {
  const people = usePeople();
  const { data, changes, onPhone, parked, status, reload } = useDraft();
  const [report, setReport] = useState<Report | null>(null);
  const [busy, setBusy] = useState<"check" | "publish" | null>(null);
  const [asking, setAsking] = useState(false);
  const [summary, setSummary] = useState("");
  const never = data ? data.version === null : false;
  const nothing = changes === 0 && !never;

  const check = async () => {
    setBusy("check");
    try {
      const r = await checkDraft();
      setReport({ errors: r.errors, warnings: r.warnings, ok: r.errors.length === 0 && r.warnings.length === 0 });
    } catch {
      toast.error(t.planEdit.draft.offlineNeeded);
    } finally {
      setBusy(null);
    }
  };

  const publish = async () => {
    setBusy("publish");
    try {
      const r = await publishDraft(summary);
      setAsking(false);
      setSummary("");
      setReport(null);
      reloadPlan();
      toast.success(t.planEdit.draft.published(r.version));
    } catch (e) {
      if (e instanceof ApiError && e.status === 422) {
        const body = (e.body ?? {}) as { errors?: string[]; warnings?: string[] };
        setAsking(false);
        setReport({ errors: body.errors ?? [], warnings: body.warnings ?? [], refused: true });
      } else if (e instanceof ApiError && e.status === 409) {
        setAsking(false);
        toast(t.planEdit.draft.nothing);
        reload();
      } else toast.error(t.planEdit.draft.failed);
    } finally {
      setBusy(null);
    }
  };

  const bad = status === "error";
  return (
    <section aria-label={t.planEdit.draft.draftNote} className="sticky top-[var(--dev-bar-h,0px)] z-20 -mx-4 mb-5 border-b border-line bg-paper/95 px-4 py-2.5 backdrop-blur sm:mx-0 sm:rounded-2xl sm:border sm:px-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <p className="min-w-0 flex-1 text-sm font-medium text-ink" aria-live="polite">
          {bad ? t.planEdit.draft.loadFailed : status === "ready" ? (never ? t.planEdit.draft.neverPublished : t.planEdit.draft.changes(changes)) : t.common.loading}
        </p>
        <div className="flex items-center gap-2">
          <button type="button" onClick={check} disabled={busy !== null || status !== "ready"} className="btn btn-secondary btn-sm">
            {busy === "check" ? t.planEdit.draft.checking : t.planEdit.draft.check}
          </button>
          <button type="button" onClick={() => setAsking(true)} disabled={busy !== null || status !== "ready" || nothing || people.readOnly || !people.online} className="btn btn-primary btn-sm">
            {t.planEdit.draft.publish}
          </button>
        </div>
      </div>
      {parked > 0 && <p className="mt-1 text-meta text-ink-3">{t.planEdit.draft.parked(parked)}</p>}
      {onPhone > 0 && <p className="mt-1 text-meta text-ink-3">{t.planEdit.draft.onPhone(onPhone)}</p>}
      {bad && (
        <button type="button" onClick={reload} className="btn btn-ghost btn-sm mt-1">
          {t.common.retry}
        </button>
      )}

      {report && data && (
        <div role="region" aria-label={t.planEdit.check.title} className="mt-3 max-h-[50vh] overflow-y-auto rounded-xl border border-line bg-card px-3 py-2">
          <div className="flex items-start justify-between gap-3">
            <h2 className="text-sm font-semibold text-ink">{report.refused ? t.planEdit.draft.refused : report.ok ? t.planEdit.check.title : report.errors.length ? t.planEdit.check.errors(report.errors.length) : t.planEdit.check.warnings(report.warnings.length)}</h2>
            <button type="button" onClick={() => setReport(null)} className="btn btn-ghost btn-sm -my-1 -mr-2">
              {t.planEdit.check.close}
            </button>
          </div>
          {report.ok && (
            <p className="flex items-center gap-2 py-2 text-sm text-ink">
              <CircleCheck size={16} className="text-positive" aria-hidden /> {t.planEdit.check.allGood}
            </p>
          )}
          {report.errors.length > 0 && (
            <ul className="divide-y divide-line" aria-label={t.planEdit.check.errors(report.errors.length)}>
              {report.errors.map((m) => (
                <Finding key={m} message={m} source={data.source} budgetIds={data.budgetIds} tone="error" />
              ))}
            </ul>
          )}
          {report.warnings.length > 0 && (
            <>
              <h3 className="subhead mt-2">{t.planEdit.check.warnings(report.warnings.length)}</h3>
              <ul className="divide-y divide-line">
                {report.warnings.map((m) => (
                  <Finding key={m} message={m} source={data.source} budgetIds={data.budgetIds} tone="warning" />
                ))}
              </ul>
            </>
          )}
        </div>
      )}

      <Dialog
        open={asking}
        onClose={() => setAsking(false)}
        title={t.planEdit.draft.publishTitle}
        footer={
          <>
            <DialogCancel />
            <button type="button" onClick={publish} disabled={busy !== null} className="btn btn-primary">
              {busy === "publish" ? t.planEdit.draft.publishing : t.planEdit.draft.confirmPublish}
            </button>
          </>
        }
      >
        <p className="mb-3 text-sm text-ink-2">{t.planEdit.draft.publishBody}</p>
        <label htmlFor="publish-summary" className="label">
          {t.planEdit.draft.summaryLabel}
        </label>
        <input id="publish-summary" className="field" type="text" maxLength={500} value={summary} onChange={(e) => setSummary(e.target.value)} aria-describedby="publish-summary-help" />
        <p id="publish-summary-help" className="mt-1 text-meta text-ink-3">
          {t.planEdit.draft.summaryHelp}
        </p>
      </Dialog>
    </section>
  );
}
