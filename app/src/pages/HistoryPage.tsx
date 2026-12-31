import { useCallback, useEffect, useId, useState } from "react";
import { withAssistantName } from "@/components/AssistantName";
import { ChangeList } from "@/components/history/ChangeList";
import { Dialog, DialogCancel } from "@/components/Dialog";
import { Disclosure } from "@/components/Disclosure";
import { EmptyState } from "@/components/EmptyState";
import { FeatureScaffold } from "@/components/FeatureScaffold";
import { LoadError } from "@/components/LoadError";
import { SectionTitle } from "@/components/PageHeader";
import { SkeletonList } from "@/components/Skeleton";
import { t } from "@/i18n";
import { isAssistant } from "@/lib/assistant";
import { reloadPublishedPlan } from "@/lib/content";
import { ApiError } from "@/lib/people-api";
import { usePeople } from "@/lib/people";
import { author, type ChangePage, fetchChanges, fetchVersions, inTripTime, type PlanChange, type PlanVersion, type PublishFailure, resetDraft, restoreVersion } from "@/lib/plan-history";
import { toast } from "@/lib/toast";

interface Loaded {
  versions: PlanVersion[];
  failure: PublishFailure | null;
  /** The changes not yet published (the first page of them, and how many there are). */
  draft: ChangePage;
}

/**
 * History: the published versions of the plan, what changed in each, and (for an owner) the way back. Owners and travelers read it;
 * followers never get here (the Worker refuses them as well). Rolling back never deletes anything: it publishes an earlier version's
 * plan as a new version. Discarding the draft's unpublished changes keeps them in the log, marked.
 */
export default function HistoryPage() {
  const people = usePeople();
  const owner = !!people.me?.admin;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [failed, setFailed] = useState(false);
  const [restoring, setRestoring] = useState<PlanVersion | null>(null);
  const [discarding, setDiscarding] = useState(false);
  const tx = t.history;

  const load = useCallback(async () => {
    try {
      const [{ versions, last_publish_failure }, draft] = await Promise.all([fetchVersions(), fetchChanges({ version: "draft", limit: 50 })]);
      setLoaded({ versions, draft, failure: last_publish_failure });
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  /** After a roll back or a discard: the page lists the new state, and every plan page fetches the published plan again. */
  const refreshed = () => {
    reloadPublishedPlan();
    return load();
  };

  const current = loaded?.versions[0]?.version ?? null;
  const unpublished = loaded?.draft.total ?? 0;

  return (
    <FeatureScaffold group="history" about={owner ? tx.lede : tx.ledeTraveler}>
      {!loaded ? (
        failed ? (
          <LoadError message={tx.loadFailed} onRetry={() => void load()} />
        ) : (
          <SkeletonList rows={3} rowClassName="h-24" />
        )
      ) : (
        <div className="space-y-8">
          <Draft draft={loaded.draft} version={current} owner={owner} online={people.online && !people.readOnly} onDiscard={() => setDiscarding(true)} />
          {loaded.failure && <FailedPublish failure={loaded.failure} />}
          <section aria-labelledby="history-versions">
            <SectionTitle id="history-versions">{tx.versionsTitle}</SectionTitle>
            {loaded.versions.length === 0 ? (
              <EmptyState title={tx.noVersions} body={tx.noVersionsBody} />
            ) : (
              <ol className="grid gap-4">
                {loaded.versions.map((v) => (
                  <li key={v.version}>
                    <VersionCard v={v} isCurrent={v.version === current} owner={owner} online={people.online && !people.readOnly} onRestore={() => setRestoring(v)} />
                  </li>
                ))}
              </ol>
            )}
          </section>
        </div>
      )}
      {restoring && (
        <RestoreDialog
          v={restoring}
          unpublished={unpublished}
          onClose={() => setRestoring(null)}
          onDone={async (made) => {
            setRestoring(null);
            toast.success(tx.restored(made, restoring.version));
            await refreshed();
          }}
        />
      )}
      {discarding && current !== null && (
        <DiscardDialog
          version={current}
          unpublished={unpublished}
          onClose={() => setDiscarding(false)}
          onDone={async () => {
            setDiscarding(false);
            toast.success(tx.discarded);
            await refreshed();
          }}
        />
      )}
    </FeatureScaffold>
  );
}

/** "Not published yet: N changes" with the changes, and for an owner the way to throw them away. */
function Draft({ draft, version, owner, online, onDiscard }: { draft: ChangePage; version: number | null; owner: boolean; online: boolean; onDiscard: () => void }) {
  const tx = t.history;
  if (draft.total === 0) return <p className="text-sm text-ink-3">{tx.upToDate}</p>;
  return (
    <section aria-labelledby="history-draft" className="card p-4">
      <h2 id="history-draft" className="font-display text-lg font-medium text-ink">
        {tx.unpublished(draft.total)}
      </h2>
      <p className="mt-1 text-sm text-ink-2">{tx.unpublishedBody}</p>
      <Disclosure title={tx.showChanges} count={draft.total} className="mt-2">
        <ChangeList changes={draft.changes} label={tx.unpublished(draft.total)} />
      </Disclosure>
      {owner && version !== null && (
        <button type="button" className="btn btn-secondary mt-3" disabled={!online} onClick={onDiscard}>
          {tx.discard}
        </button>
      )}
    </section>
  );
}

/** Why the last publish did not go through: the problems the checks found (the first few), or that it stopped half-way. Gone once a publish succeeds. */
function FailedPublish({ failure }: { failure: PublishFailure }) {
  const tx = t.history;
  const when = inTripTime(failure.at);
  const at = tx.at(when.date, when.time);
  return (
    <section aria-labelledby="history-failed" role="alert" className="card border border-highlight bg-highlight-soft p-4">
      <h2 id="history-failed" className="font-display text-lg font-medium text-ink">
        {withAssistantName(failure.kind === "errors" ? tx.failedErrors(at, author(failure), failure.count) : tx.failedStep(at, author(failure)), isAssistant(failure.by_id))}
      </h2>
      {failure.kind === "errors" && (
        <>
          <p className="mt-1 text-sm text-ink-2">{tx.failedBody}</p>
          <ul className="mt-2 list-disc space-y-0.5 pl-5 text-sm text-ink-2">
            {failure.messages.map((m, i) => (
              <li key={`${i}-${m}`} className="break-words">
                {m}
              </li>
            ))}
          </ul>
          {failure.count > failure.messages.length && <p className="mt-1 text-xs text-ink-3">{tx.failedMore(failure.messages.length, failure.count)}</p>}
        </>
      )}
    </section>
  );
}

function VersionCard({ v, isCurrent, owner, online, onRestore }: { v: PlanVersion; isCurrent: boolean; owner: boolean; online: boolean; onRestore: () => void }) {
  const tx = t.history;
  const panel = useId();
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState<{ changes: PlanChange[]; next: number | null; total: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const when = inTripTime(v.published_at);

  const more = async (before: number | null) => {
    setBusy(true);
    try {
      const p = await fetchChanges({ version: v.version, before, limit: 50 });
      setPage((old) => ({ changes: [...(old?.changes ?? []), ...p.changes], next: p.next, total: p.total }));
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const toggle = () => {
    setOpen(!open);
    if (!open && !page) void more(null);
  };

  return (
    <article className="card p-4" aria-labelledby={`${panel}-name`}>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h3 id={`${panel}-name`} className="font-display text-lg font-medium text-ink">
          {tx.versionName(v.version)}
        </h3>
        {isCurrent && <span className="rounded-full bg-accent-soft px-2 py-0.5 text-xs font-medium text-accent">{tx.current}</span>}
      </div>
      <p className="mt-1 text-sm text-ink-2">{withAssistantName(tx.publishedBy(author(v), tx.at(when.date, when.time)), isAssistant(v.by_id))}</p>
      {v.restored_from !== null && <p className="mt-1 text-sm text-ink">{tx.restoredFrom(v.restored_from)}</p>}
      {v.summary && <p className="mt-1 text-sm text-ink">{v.summary}</p>}
      {v.counts?.days !== undefined && v.counts.pages !== undefined && <p className="mt-1 text-xs text-ink-3">{tx.counts({ days: v.counts.days, pages: v.counts.pages })}</p>}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button type="button" className="btn btn-secondary" aria-expanded={open} aria-controls={panel} onClick={toggle}>
          {open ? tx.hideChanges : tx.showChanges}
        </button>
        {owner && !isCurrent && v.restorable && (
          <button type="button" className="btn btn-primary" disabled={!online} onClick={onRestore}>
            {tx.restore}
          </button>
        )}
      </div>
      {owner && !isCurrent && !v.restorable && <p className="mt-2 text-xs text-ink-3">{tx.cannotRestore}</p>}

      <div id={panel} hidden={!open} className="mt-3">
        {open && !page && !failed && <SkeletonList rows={2} rowClassName="h-12" />}
        {open && failed && <LoadError compact message={tx.loadFailed} onRetry={() => void more(page?.next ?? null)} />}
        {open && page && (page.changes.length === 0 ? <p className="text-sm text-ink-3">{tx.noChanges}</p> : <ChangeList changes={page.changes} label={tx.versionName(v.version)} />)}
        {open && page?.next != null && (
          <button type="button" className="btn btn-ghost mt-2" disabled={busy} onClick={() => void more(page.next)}>
            {busy ? tx.loadingChanges : tx.moreChanges}
          </button>
        )}
      </div>
    </article>
  );
}

/** A server answer worth a sentence of its own, else the general one. */
const reason = (e: unknown) => (e instanceof ApiError && e.code === "no_source" ? t.history.cannotRestore : t.history.restoreFailed);

function RestoreDialog({ v, unpublished, onClose, onDone }: { v: PlanVersion; unpublished: number; onClose: () => void; onDone: (madeVersion: number) => Promise<void> }) {
  const tx = t.history;
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const box = useId();
  const needsAgreement = unpublished > 0;
  const go = async () => {
    setBusy(true);
    try {
      const r = await restoreVersion(v.version, needsAgreement);
      await onDone(r.version);
    } catch (e) {
      toast.error(reason(e));
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={tx.restoreTitle(v.version)}
      footer={
        <>
          <DialogCancel />
          <button type="button" className="btn btn-primary" disabled={busy || (needsAgreement && !agreed)} onClick={() => void go()}>
            {busy ? tx.working : tx.restoreConfirm(v.version)}
          </button>
        </>
      }
    >
      <p className="text-sm text-ink-2">{tx.restoreBody(v.version)}</p>
      {needsAgreement && (
        <div className="mt-4 rounded-xl border border-line-strong p-3">
          <p className="text-sm font-medium text-ink">{tx.restoreDiscard(unpublished)}</p>
          <label htmlFor={box} className="mt-2 flex min-h-11 items-center gap-3 text-sm text-ink">
            <input id={box} type="checkbox" className="size-5" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
            {tx.restoreDiscardAgree}
          </label>
        </div>
      )}
    </Dialog>
  );
}

function DiscardDialog({ version, unpublished, onClose, onDone }: { version: number; unpublished: number; onClose: () => void; onDone: () => Promise<void> }) {
  const tx = t.history;
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      await resetDraft();
      await onDone();
    } catch {
      toast.error(tx.restoreFailed);
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={tx.discardTitle}
      footer={
        <>
          <DialogCancel />
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void go()}>
            {busy ? tx.working : tx.discardConfirm}
          </button>
        </>
      }
    >
      <p className="text-sm text-ink-2">{tx.discardBody(unpublished, version)}</p>
    </Dialog>
  );
}
