import { Trash2 } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { t } from "@/i18n";
import { tripToday } from "@/lib/dates";
import { linkedValues, ownedByCatalogue, unlinkedValues } from "@/lib/catalogue-picker";
import { usePeople } from "@/lib/people";
import type { PlanOp } from "@/lib/plan-draft";
import { type DraftData, useDraft } from "@/lib/plan-draft";
import { withDayStays } from "@/shared/plan/date-checks";
import { type Collection, deletable, type Field, fieldsOf } from "@/lib/plan-fields";
import { changedFields, freeId, ID_PATTERN, rowFromValues, sortProblems, type Values, valuesFromRow, wrongFields } from "@/lib/plan-forms";
import { editHref } from "@/lib/plan-links";
import { cityWord, rowName, takenIds } from "@/lib/plan-names";
import { changeStatus, type StatusAction } from "@/lib/plan-status";
import { refusalOf, type Refusal, usePlanWrite } from "@/lib/plan-writes";
import { toast } from "@/lib/toast";
import type { CatalogPlace } from "@/shared/catalogue";
import type { ItemCollection, Row } from "@/shared/plan/source";
import { Disclosure } from "../Disclosure";
import { EmptyState } from "../EmptyState";
import { ErrorSummary } from "../ErrorSummary";
import { SkeletonList } from "../Skeleton";
import { CataloguePicker, type LinkHow } from "./CataloguePicker";
import { ConflictPanel } from "./Conflict";
import { FieldInput, fieldLabel } from "./FieldInput";
import { StatusActions } from "./StatusActions";

/** The row a key names in the draft, and the stamp it was last saved with. */
function findRow(c: Collection, key: string, d: DraftData): { row?: Row; stamp?: string; budgetKey?: string } {
  if (c.shape === "item" && c.item) return { row: d.source.items[c.item].rows.find((r) => r.id === key), stamp: d.stamps.items[key] };
  if (c.id === "budget") {
    const i = d.budgetIds.indexOf(key);
    return { row: i === -1 ? undefined : d.source.budget.rows[i], stamp: d.stamps.budget[key], budgetKey: key };
  }
  if (c.id === "prep-tasks") return { row: d.source.prepTasks.rows.find((r) => r.id === key), stamp: d.stamps["prep-tasks"][key] };
  if (c.id === "prep-tips") return { row: d.source.prepTips.rows.find((r) => r.id === key), stamp: d.stamps["prep-tips"][key] };
  if (c.id === "images") return { row: d.source.images.rows.find((r) => r.id === key), stamp: d.stamps.images[key] };
  if (c.id === "aliases") return { row: d.source.aliases.rows.find((r) => `${r.id}/${r.alias}` === key) };
  if (c.id === "retired-facts") return { row: d.source.retiredFacts.rows.find((r) => r.pattern === key) };
  return {};
}

/** Loads the row, then hands it to the form. A form is made once per row, so what is typed is never replaced by a reload. */
export function RowEditor({ c, rowKey }: { c: Collection; rowKey: string }) {
  const { data, status, reload } = useDraft();
  if (!data) {
    return status === "error" ? (
      <EmptyState title={t.planEdit.draft.loadFailed} action={<button type="button" onClick={reload} className="btn btn-primary">{t.common.retry}</button>} />
    ) : (
      <SkeletonList rows={4} rowClassName="h-14" />
    );
  }
  const isNew = rowKey === "";
  const found = isNew ? {} : findRow(c, rowKey, data);
  if (!isNew && !found.row) {
    return <EmptyState title={t.planEdit.form.notFound} body={t.planEdit.form.notFoundBody} action={<Link to={editHref(c.id)} className="btn btn-primary">{t.planEdit.backToList(t.planEdit.collections[c.id])}</Link>} />;
  }
  return <RowForm key={`${c.id}/${rowKey}`} c={c} rowKey={rowKey} row={found.row} stamp={found.stamp} data={data} />;
}

/** What a destination's days say for it (withDayStays). */
const FROM_DAYS = new Set(["order", "arrive", "depart", "nights"]);

/** Which key a form's row has once saved. */
const keyOf = (c: Collection, row: Row): string => (c.id === "aliases" ? `${row.id}/${row.alias}` : c.id === "retired-facts" ? row.pattern : row.id);

function RowForm({ c, rowKey, row, stamp, data }: { c: Collection; rowKey: string; row?: Row; stamp?: string; data: DraftData }) {
  const navigate = useNavigate();
  const people = usePeople();
  const write = usePlanWrite();
  const { reload } = useDraft();
  const isNew = rowKey === "";
  const fields = useMemo(() => fieldsOf(c), [c]);
  const options = fields.find((f) => f.key === "status")?.options ?? [];
  const nameKey = fields.some((f) => f.key === "name_en") ? "name_en" : fields.some((f) => f.key === "title") ? "title" : "";
  const formId = useRef(`pe-${Math.random().toString(36).slice(2, 8)}`).current;

  const [values, setValues] = useState<Values>(() => {
    const v = valuesFromRow(fields, row);
    if (row) return v;
    // A new row starts as an idea, suggested by the person making it (their account id: the plan names people by id), added today.
    if ("status" in v) v.status = options.includes("suggested") ? "suggested" : (options[0] ?? "");
    if ("suggested_by" in v) v.suggested_by = people.myId ?? "";
    if ("added_on" in v) v.added_on = tripToday();
    if ("who" in v) v.who = "all";
    if ("added_by" in v) v.added_by = people.myId ?? "";
    return v;
  });
  const [problems, setProblems] = useState<{ byField: Record<string, string>; general: string[] }>({ byField: {}, general: [] });
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState<Refusal | null>(null);
  const [base, setBase] = useState(stamp);
  // The row a save is written over: what the form does not ask for is kept from it, so after a conflict it is the one that won.
  const [under, setUnder] = useState(row);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const idTouched = useRef(false);
  const taken = useMemo(() => takenIds(data.source), [data.source]);
  const singular = t.planEdit.singular[c.id];

  /** The short names in use, among the rows this one must differ from. */
  const pool = (): ReadonlySet<string> => (c.shape === "item" ? taken : new Set((c.id === "prep-tasks" ? data.source.prepTasks : c.id === "prep-tips" ? data.source.prepTips : data.source.images).rows.map((r) => r.id)));

  // A new row's short name follows its name until the person writes their own.
  const set = (key: string, v: string) => {
    if (key === "id") idTouched.current = true;
    setValues((x) => ({ ...x, [key]: v, ...(isNew && !idTouched.current && key === nameKey && c.shape !== "budget" ? { id: freeId(v, pool()) } : {}) }));
  };

  // Once the days visit a destination they say when, and in which order: it is asked only for a place no day is at yet.
  const visited = useMemo(() => c.id === "destinations" && row?.status === "chosen" && data.source.days.length > 0 && !!withDayStays(data.source).items.destinations.rows.find((r) => r.id === rowKey)?.arrive, [c.id, data.source, row, rowKey]);
  // One that no day is at yet has no dates either (`withDayStays`), so only its place in the order is worth asking.
  const planned = c.id === "destinations" && values.status === "chosen" && data.source.days.length > 0;
  const unasked = (f: Field) => !!f.hidden || (FROM_DAYS.has(f.key) && (visited || (planned && f.key !== "order")));

  const fieldIds = (key: string) => `${formId}-${key}`;
  const known = (path: string) => fields.some((f) => f.key === path && !unasked(f));

  /** The checks a form can make alone: the server makes the rest. */
  const localProblems = (v: Values): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const [k, w] of Object.entries(wrongFields(fields, v, valuesFromRow(fields, row)))) out[k] = t.planEdit.form.wrong[w];
    for (const f of fields) {
      if (f.key === "status" && !isNew) continue;
      if (f.required && !(v[f.key] ?? "").trim() && !(f.key === "id" && !isNew)) out[f.key] = t.planEdit.form.fillIn;
    }
    if (isNew && c.shape !== "budget" && c.id !== "retired-facts" && c.id !== "aliases" && v.id && !ID_PATTERN.test(v.id)) out.id = t.planEdit.form.idHelp;
    if (isNew && v.id && c.shape === "item" && taken.has(v.id)) out.id = t.planEdit.form.idTaken;
    return out;
  };

  const opFor = (next: Row, baseStamp: string | undefined): PlanOp => {
    if (c.shape === "budget") return isNew ? { type: "add-budget", tmp: `tmp-${Math.random().toString(36).slice(2, 8)}`, row: next } : { type: "put", coll: "budget", key: rowKey, row: next, ...(baseStamp ? { base: baseStamp } : {}) };
    return { type: "put", coll: c.id, key: keyOf(c, next), row: next, ...(!isNew && baseStamp ? { base: baseStamp } : {}) };
  };

  const save = async (typed: Values = values, baseStamp = base, over = under) => {
    // A city typed by its name is stored as the word the rows use; one that was already there stays as it is.
    const v = typed.city && typed.city !== row?.city ? { ...typed, city: cityWord(typed.city, data.source) } : typed;
    const local = localProblems(v);
    if (Object.keys(local).length) {
      setProblems({ byField: local, general: [] });
      setAttempt((a) => a + 1);
      return;
    }
    setBusy(true);
    setProblems({ byField: {}, general: [] });
    try {
      const next = rowFromValues(fields, v, over);
      const done = await write(opFor(next, baseStamp));
      toast.success(done.queued ? t.planEdit.form.savedOnPhone : t.planEdit.form.saved);
      navigate(editHref(c.id));
    } catch (e) {
      const r = refusalOf(e);
      if (r?.status === 409) setConflict(r);
      else if (r) {
        setProblems(sortProblems(r.problems.length ? r.problems : [r.message], known));
        setAttempt((a) => a + 1);
      }
      // Anything else: the write queue has already said what went wrong.
    } finally {
      setBusy(false);
    }
  };

  const act = (action: StatusAction, reason?: string) => {
    const today = tripToday();
    const current = rowFromValues(fields, values, under);
    const r = changeStatus(current, action, today, reason, options);
    if (!r.ok) return;
    const next = valuesFromRow(fields, r.row);
    setValues(next);
    void save(next);
  };

  const remove = async () => {
    setBusy(true);
    try {
      await write({ type: "delete", coll: c.id, key: rowKey });
      toast.success(t.planEdit.form.saved);
      navigate(editHref(c.id));
    } catch {
      toast.error(t.planEdit.remove.refused);
      reload();
    } finally {
      setBusy(false);
      setConfirmDelete(false);
    }
  };

  // A place once rejected is a decision: the server keeps it (worker/plan/collections.ts isTracked), so no Remove is offered.
  const canDelete = !isNew && deletable(c) && row?.status !== "rejected" && (!c.ownerOnly || people.viewer?.admin);
  const owned = !c.ownerOnly || people.viewer?.admin;
  const name = isNew ? "" : (nameKey ? values[nameKey] : "") || rowName(row ?? {}, c.id);

  // Fields up front, and the rest under More. `id` is typed only for a new row.
  const hasCatalogue = !!c.item && fields.some((f) => f.key === "catalog_id");
  const shown = fields.filter((f) => !unasked(f) && !(f.control === "status" && !isNew) && !(f.key === "catalog_id" && hasCatalogue));
  // What names an existing row is not changed: saved under another name it would be a second row.
  const keyFields = isNew ? [] : c.id === "aliases" ? ["id", "alias"] : c.id === "retired-facts" ? ["pattern"] : [];
  const lockedId = !isNew && !keyFields.length && fields.some((f) => f.key === "id");
  const isMore = (f: Field) => !!f.more && !problems.byField[f.key] && !(f.key === "reason" && values.status === "rejected");
  const main = shown.filter((f) => !isMore(f) && !(f.key === "id" && lockedId));
  const more = shown.filter(isMore);
  // While a row is linked, the fields the catalogue owns show what is stored and cannot be changed here.
  const locked = new Set<string>([...keyFields, ...(hasCatalogue && values.catalog_id ? ownedByCatalogue(c.item) : [])]);

  const link = (place: CatalogPlace, how: LinkHow) => {
    if (!c.item) return;
    setValues((v) => linkedValues(c.item as ItemCollection, v, place));
    if (how === "existing") toast.success(t.planEdit.catalogue.existing);
    else if (how === "added") toast.success(t.planEdit.catalogue.added);
  };

  const summary = Object.entries(problems.byField).map(([key, message]) => ({
    label: fieldLabel(key),
    message,
    target: () => document.getElementById(fieldIds(key)),
  }));

  const control = (f: Field, readOnly = false) => (
    <FieldInput key={f.key} field={f} id={fieldIds(f.key)} value={values[f.key] ?? ""} onChange={(v) => set(f.key, v)} error={problems.byField[f.key]} isNew={isNew} disabled={busy || readOnly || !owned} />
  );

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      noValidate
      aria-label={isNew ? t.planEdit.form.newTitle(singular) : name}
      className="grid grid-cols-1 gap-4"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-display text-xl font-medium text-ink">{isNew ? t.planEdit.form.newTitle(singular) : name || t.planEdit.list.noName}</h2>
        <Link to={editHref(c.id)} className="hit text-sm text-ink-3 hover:text-ink">
          {t.planEdit.backToList(t.planEdit.collections[c.id])}
        </Link>
      </div>

      {c.ownerOnly && !owned && <p className="rounded-lg bg-accent-soft px-3 py-2 text-sm text-ink">{t.planEdit.advanced.ownerOnly}</p>}
      {!people.online && <p className="rounded-lg bg-sunken px-3 py-2 text-sm text-ink-2">{t.planEdit.form.offline}</p>}

      {!isNew && fields.some((f) => f.control === "status") && <StatusActions status={values.status} options={options} busy={busy} onAct={act} />}

      {conflict && (
        <ConflictPanel
          differences={changedFields(fields.filter((f) => !unasked(f)), values, (conflict.current?.data ?? {}) as Row).map((k) => ({ label: fieldLabel(k), now: ((conflict.current?.data ?? {}) as Row)[k] ?? "", mine: values[k] ?? "" }))}
          gone={!conflict.current}
          onKeepMine={() => {
            const next = conflict.current?.updated_at;
            // Deleted meanwhile: mine is written whole again.
            const theirs = (conflict.current?.data as Row | undefined) ?? under;
            // What this form does not ask for, and did not set itself (a decision's date), was not changed here: theirs stands.
            const [now, before] = [valuesFromRow(fields, theirs), valuesFromRow(fields, under)];
            const mine = { ...values, ...Object.fromEntries(fields.filter((f) => unasked(f) && values[f.key] === before[f.key]).map((f) => [f.key, now[f.key]])) };
            setConflict(null);
            setBase(next);
            setUnder(theirs);
            setValues(mine);
            void save(mine, next, theirs);
          }}
          onTakeTheirs={() => {
            const cur = conflict.current;
            setConflict(null);
            setBase(cur?.updated_at);
            setUnder((cur?.data ?? {}) as Row);
            setValues(valuesFromRow(fields, (cur?.data ?? {}) as Row));
          }}
        />
      )}

      {summary.length > 0 && <ErrorSummary key={attempt} items={summary} />}
      {problems.general.length > 0 && (
        <div role="alert" className="problem-box px-3 py-2 text-sm">
          <p className="problem">{t.planEdit.form.general}</p>
          <ul className="mt-1 grid gap-0.5 text-ink">
            {problems.general.map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
        </div>
      )}

      {keyFields.length > 0 && owned && <p className="text-meta text-ink-3">{t.planEdit.form.keyLocked}</p>}
      {hasCatalogue && c.item && <CataloguePicker collection={c.item} values={values} disabled={busy || !owned || people.readOnly} onLink={link} onUnlink={() => setValues(unlinkedValues)} />}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {main.map((f) => (
          <div key={f.key} className={f.control === "longtext" || f.control === "steps" || f.control === "people" || f.control === "who" ? "sm:col-span-2" : undefined}>
            {control(f, locked.has(f.key))}
          </div>
        ))}
      </div>

      {(more.length > 0 || lockedId) && (
        <Disclosure key={`${attempt}-${more.some((f) => problems.byField[f.key])}`} title={t.planEdit.form.more} defaultOpen={more.some((f) => problems.byField[f.key])} className="border-t border-line pt-1">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {lockedId && control(fields.find((f) => f.key === "id") as Field, true)}
            {more.map((f) => (
              <div key={f.key} className={f.control === "longtext" || f.control === "steps" ? "sm:col-span-2" : undefined}>
                {control(f, locked.has(f.key))}
              </div>
            ))}
          </div>
        </Disclosure>
      )}

      <div className="sticky bottom-[calc(var(--tabbar-h)+env(safe-area-inset-bottom))] z-10 -mx-4 flex flex-wrap items-center justify-end gap-2 border-t border-line bg-paper/95 px-4 py-3 backdrop-blur sm:static sm:mx-0 sm:border-0 sm:bg-transparent sm:px-0">
        {canDelete &&
          (confirmDelete ? (
            <span className="mr-auto flex flex-wrap items-center gap-1">
              <span className="text-sm text-ink-2">{t.planEdit.remove.title(singular)}</span>
              <button type="button" onClick={() => setConfirmDelete(false)} disabled={busy} className="btn btn-ghost btn-sm">
                {t.planEdit.remove.keep}
              </button>
              <button type="button" onClick={() => void remove()} disabled={busy} className="btn btn-ghost btn-sm text-accent">
                <Trash2 size={14} aria-hidden /> {t.planEdit.remove.confirm}
              </button>
            </span>
          ) : (
            <button type="button" onClick={() => setConfirmDelete(true)} disabled={busy} className="btn btn-ghost btn-sm mr-auto text-accent">
              <Trash2 size={14} aria-hidden /> {t.planEdit.remove.button}
            </button>
          ))}
        <Link to={editHref(c.id)} className="btn btn-ghost">
          {t.common.cancel}
        </Link>
        <button type="submit" disabled={busy || !owned || people.readOnly} className="btn btn-primary">
          {busy ? t.planEdit.form.saving : t.planEdit.form.save}
        </button>
      </div>
    </form>
  );
}
