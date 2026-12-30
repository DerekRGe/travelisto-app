import { Plus, Trash2 } from "lucide-react";
import { useMemo, useReducer, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { useSwitch } from "@/lib/switches";
import { t } from "@/i18n";
import { usePeople } from "@/lib/people";
import { type DraftData, type PlanOp, useDraft } from "@/lib/plan-draft";
import { changesetFields, dayFields, type Field, optionFields, pageFields, stopFields } from "@/lib/plan-fields";
import { sortProblems, type Values, wrongFields } from "@/lib/plan-forms";
import { editHref } from "@/lib/plan-links";
import { cityWord } from "@/lib/plan-names";
import { cleanStop, stopsOf, stopsReducer } from "@/lib/plan-stops";
import { refusalOf, type Refusal, usePlanWrite } from "@/lib/plan-writes";
import { toast } from "@/lib/toast";
import { Disclosure } from "../Disclosure";
import { EmptyState } from "../EmptyState";
import { ErrorSummary } from "../ErrorSummary";
import { SkeletonList } from "../Skeleton";
import { ConflictPanel } from "./Conflict";
import { FieldInput, fieldLabel } from "./FieldInput";
import { MarkdownPreview } from "./MarkdownPreview";
import { StopsEditor } from "./StopsEditor";

export type DocKind = "days" | "pages" | "changesets" | "notes";
type Doc = Record<string, unknown>;

interface Found {
  data: Doc;
  body: string;
  stamp?: string;
}

/** The text of a front matter value in a form field: lists one item per line, numbers as written. */
const asText = (v: unknown): string => (Array.isArray(v) ? v.filter((x) => typeof x === "string").join("\n") : v === undefined || v === null ? "" : String(v));
const asList = (v: string): string[] => v.split("\n").map((s) => s.trim()).filter(Boolean);

function find(kind: DocKind, key: string, d: DraftData): Found | undefined {
  const s = d.source;
  if (kind === "days") {
    const x = s.days.find((y) => y.name === `${key}.md`);
    return x && { data: x.data, body: x.body, stamp: d.stamps.days[key] };
  }
  if (kind === "changesets") {
    const x = s.changesets.find((y) => String(y.data.id) === key);
    return x && { data: x.data, body: x.body, stamp: d.stamps.changesets[key] };
  }
  if (kind === "pages") {
    const x = s.pages.find((y) => y.path === key);
    return x && { data: x.data, body: x.body, stamp: d.stamps.pages[key] };
  }
  const x = s.notes.find((y) => y.path === key);
  return x && { data: {}, body: x.body, stamp: d.stamps.notes[key] };
}

export function DocEditor({ kind, docKey }: { kind: DocKind; docKey: string }) {
  const { data, status, reload } = useDraft();
  if (!data) {
    return status === "error" ? <EmptyState title={t.planEdit.draft.loadFailed} action={<button type="button" onClick={reload} className="btn btn-primary">{t.common.retry}</button>} /> : <SkeletonList rows={4} rowClassName="h-14" />;
  }
  const found = docKey === "" ? undefined : find(kind, docKey, data);
  if (docKey !== "" && !found) {
    return <EmptyState title={t.planEdit.form.notFound} body={t.planEdit.form.notFoundBody} action={<Link to={editHref(kind)} className="btn btn-primary">{t.planEdit.backToList(t.planEdit.collections[kind])}</Link>} />;
  }
  return <DocForm key={`${kind}/${docKey}`} kind={kind} docKey={docKey} found={found} source={data.source} />;
}

interface OptionDraft {
  id: string;
  title: string;
  summary: string;
  affects: string;
}

/** A proposal's options as its form holds them. */
const optionsIn = (data: Doc | undefined): OptionDraft[] =>
  Array.isArray(data?.options) ? (data.options as Doc[]).map((o) => ({ id: asText(o.id), title: asText(o.title), summary: asText(o.summary), affects: asText(o.affects) })) : [];
/** A day's stops as the conflict panel lists them. */
const stopLines = (stops: readonly { time?: string; title: string }[]) => stops.map((s) => [s.time, s.title].filter(Boolean).join(" ")).join("\n");
const STOP_FORM = stopFields();
const stopText = (s: object | undefined): Values => Object.fromEntries(Object.entries(s ?? {}).map(([k, v]) => [k, asText(v)]));

function DocForm({ kind, docKey, found, source }: { kind: DocKind; docKey: string; found?: Found; source: DraftData["source"] }) {
  const navigate = useNavigate();
  const people = usePeople();
  const write = usePlanWrite();
  const isNew = docKey === "";
  const fields = useMemo<Field[]>(() => (kind === "days" ? dayFields() : kind === "pages" ? pageFields() : kind === "changesets" ? changesetFields() : []), [kind]);
  // Where a day is changed on the day itself (roadmap E.7), this form asks only for what the Day page does not: the stops, title and
  // summary are kept as they are. A draft the Check found a mistake in opens whole from the Check's link, so its stops can be put right.
  const whole = (useLocation().state as { whole?: boolean } | null)?.whole;
  const inPlace = useSwitch("day-in-place");
  const aside = inPlace && kind === "days" && !whole;
  const flat = fields.filter((f) => !(aside && ((f.key === "title" && !isNew) || f.key === "summary")) && f.control !== "stops" && f.control !== "options" && f.control !== "kept" && !f.hidden);
  const optFields = useMemo(() => optionFields(), []);
  const formId = useRef(`pe-${Math.random().toString(36).slice(2, 8)}`).current;
  const owned = kind !== "notes" || !!people.viewer?.admin;

  const initial = (): Values => {
    const v: Values = Object.fromEntries(flat.map((f) => [f.key, asText(found?.data[f.key])]));
    if (!found && kind === "days") v.status = "planned";
    if (!found && kind === "changesets") v.proposed_by = people.myId ?? "";
    return v;
  };
  const [values, setValues] = useState<Values>(initial);
  const [path, setPath] = useState(docKey);
  const [body, setBody] = useState(found?.body ?? "");
  const [stops, dispatch] = useReducer(stopsReducer, found ? stopsOf(found.data) : []);
  const [options, setOptions] = useState<OptionDraft[]>(() => optionsIn(found?.data));
  const [base, setBase] = useState(found?.stamp);
  // The record a save is written over: what the form does not ask for is kept from it, so after a conflict it is the one that won.
  const [under, setUnder] = useState<Doc>(found?.data ?? {});
  const [problems, setProblems] = useState<{ byField: Record<string, string>; general: string[] }>({ byField: {}, general: [] });
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState<Refusal | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const set = (k: string, v: string) => setValues((x) => ({ ...x, [k]: v }));

  const keyNow = kind === "days" ? values.date : kind === "changesets" ? values.id : path;

  /** The front matter as the file keeps it: what is empty is left out, lists are lists, a number is a number. */
  const dataOf = (over: Doc): Doc => {
    const out: Doc = { ...over };
    for (const f of flat) {
      const typed = (values[f.key] ?? "").trim();
      const v = f.control === "city" && typed !== over[f.key] ? cityWord(typed, source) : typed;
      if (v === "") delete out[f.key];
      else if (f.control === "lines") out[f.key] = asList(values[f.key]);
      else if (f.key === "order" && kind === "pages") out[f.key] = Number(v);
      else out[f.key] = v;
    }
    // The short form has no stops to show: a day someone else changed meanwhile keeps theirs.
    if (kind === "days" && (!aside || isNew)) out.stops = stops.map(cleanStop);
    if (kind === "changesets") {
      const o = options.filter((x) => x.id || x.title);
      if (o.length) out.options = o.map((x) => ({ id: x.id.trim(), title: x.title.trim(), ...(x.summary.trim() ? { summary: x.summary.trim() } : {}), affects: asList(x.affects) }));
      else delete out.options;
      out.affects = out.affects ?? [];
      out.backlog_ids = out.backlog_ids ?? [];
    }
    return out;
  };

  const opFor = (baseStamp: string | undefined, over: Doc): PlanOp => {
    const b = isNew ? {} : baseStamp ? { base: baseStamp } : {};
    if (kind === "days" || kind === "changesets") return { type: "put-doc", coll: kind, key: keyNow, data: dataOf(over), body, ...b };
    if (kind === "pages") return { type: "put-page", key: keyNow, data: dataOf(over), body, ...b };
    return { type: "put-note", key: keyNow, body, ...b };
  };

  const known = (p: string) => flat.some((f) => f.key === p) || /^stops\.\d+\./.test(p) || /^options\.\d+\./.test(p) || p === "body";

  const local = (): Record<string, string> => {
    const out: Record<string, string> = {};
    const say = (at: string, wrong: ReturnType<typeof wrongFields>) => {
      for (const [k, w] of Object.entries(wrong)) out[`${at}${k}`] = t.planEdit.form.wrong[w];
    };
    const words = Object.fromEntries(flat.map((f) => [f.key, f.control === "city" ? cityWord(values[f.key] ?? "", source) : (values[f.key] ?? "")]));
    say("", wrongFields(flat.filter((f) => f.control !== "lines"), words, stopText(found?.data)));
    // A stop has no name of its own to find its old self by: one that was in the day as it is now is not judged again.
    const before = new Set((found ? stopsOf(found.data) : []).map((s) => JSON.stringify(cleanStop(s))));
    const old = (found ? stopsOf(found.data) : []).map((s) => stopText(s));
    stops.forEach((s, i) => {
      if (before.has(JSON.stringify(cleanStop(s)))) return;
      // What a stop of this day already said is not judged again either: only a value typed now is.
      const typed = Object.entries(wrongFields(STOP_FORM, stopText(s))).filter(([k]) => !old.some((o) => o[k] === stopText(s)[k]));
      say(`stops.${i}.`, Object.fromEntries(typed));
    });
    for (const f of flat) if (f.required && !(values[f.key] ?? "").trim() && !(f.key === "date" && !isNew)) out[f.key] = t.planEdit.form.fillIn;
    if ((kind === "pages" || kind === "notes") && !keyNow.trim()) out.path = t.planEdit.form.fillIn;
    stops.forEach((s, i) => {
      if (!s.title.trim()) out[`stops.${i}.title`] = t.planEdit.form.fillIn;
    });
    return out;
  };

  const save = async (baseStamp = base, over = under) => {
    const early = local();
    if (Object.keys(early).length) {
      setProblems({ byField: early, general: [] });
      setAttempt((a) => a + 1);
      return;
    }
    setBusy(true);
    setProblems({ byField: {}, general: [] });
    try {
      const done = await write(opFor(baseStamp, over));
      toast.success(done.queued ? t.planEdit.form.savedOnPhone : t.planEdit.form.saved);
      navigate(editHref(kind));
    } catch (e) {
      const r = refusalOf(e);
      if (r?.status === 409) setConflict(r);
      else if (r) {
        setProblems(sortProblems(r.problems.length ? r.problems : [r.message], (p) => known(p) || p === "path"));
        setAttempt((a) => a + 1);
      }
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    try {
      await write({ type: "delete", coll: kind, key: docKey });
      toast.success(t.planEdit.form.saved);
      navigate(editHref(kind));
    } catch {
      toast.error(t.planEdit.remove.refused);
    } finally {
      setBusy(false);
      setConfirmDelete(false);
    }
  };

  const title = isNew ? t.planEdit.form.newTitle(t.planEdit.singular[kind]) : String(found?.data.title ?? docKey);
  const bodyId = `${formId}-body`;
  const idOf = (k: string) => `${formId}-${k}`;
  const summary = Object.entries(problems.byField).map(([k, message]) => ({ label: k.startsWith("stops.") ? `${t.planEdit.stops.title} ${Number(k.split(".")[1]) + 1}` : k === "path" ? t.planEdit.page.pathLabel : fieldLabel(k.replace(/^options\.\d+\./, ""), "option"), message, target: () => document.getElementById(idOf(k)) }));

  const theirs = (conflict?.current?.data ?? {}) as Doc;
  const differences = conflict?.current
    ? [
        ...flat.filter((f) => asText(theirs[f.key]) !== (values[f.key] ?? "")).map((f) => ({ label: fieldLabel(f.key, kind === "pages" ? "page" : undefined), now: asText(theirs[f.key]), mine: values[f.key] ?? "" })),
        ...(kind === "days" && !aside && JSON.stringify(stopsOf(theirs).map(cleanStop)) !== JSON.stringify(stops.map(cleanStop)) ? [{ label: t.planEdit.stops.title, now: stopLines(stopsOf(theirs)), mine: stopLines(stops) }] : []),
        ...(kind === "changesets" && JSON.stringify(optionsIn(theirs)) !== JSON.stringify(options) ? [{ label: t.planEdit.changeset.optionsTitle, now: optionsIn(theirs).map((o) => o.title).join("\n"), mine: options.map((o) => o.title).join("\n") }] : []),
        ...((conflict.current.body ?? "") !== body ? [{ label: t.planEdit.form.body, now: conflict.current.body ?? "", mine: body }] : []),
      ]
    : [];

  const isWrong = (f: Field) => !!problems.byField[f.key];
  const main = flat.filter((f) => !f.more || isWrong(f));
  const more = flat.filter((f) => f.more && !isWrong(f));
  // The day's text is under More: what the server says of it opens that.
  const moreWrong = kind === "days" && !!problems.byField.body;
  // The stops say what happens. Words that say it too do not follow by themselves, so the form says which to look at.
  const textMayBeOld = kind === "days" && !isNew && !!((values.summary ?? "").trim() || body.trim()) && JSON.stringify(stops.map(cleanStop)) !== JSON.stringify(stopsOf(found?.data ?? {}).map(cleanStop));

  const fieldGrid = (list: Field[]) => (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      {list.map((f) => (
        <div key={f.key} className={f.control === "longtext" || f.control === "lines" ? "sm:col-span-2" : undefined}>
          <FieldInput field={f} scope={kind === "pages" ? "page" : undefined} id={idOf(f.key)} value={values[f.key] ?? ""} onChange={(v) => set(f.key, v)} error={problems.byField[f.key]} disabled={busy || !owned || (kind === "days" && f.key === "date" && !isNew) || (kind === "changesets" && f.key === "id" && !isNew)} />
          {kind === "days" && f.key === "date" && !isNew && <p className="mt-1 text-meta text-ink-3">{t.planEdit.day.dateLocked}</p>}
        </div>
      ))}
    </div>
  );

  const text = (
      <div className="grid min-w-0 gap-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label htmlFor={bodyId} className="label mb-0">
            {kind === "days" ? t.planEdit.day.bodyTitle : kind === "changesets" ? t.planEdit.changeset.bodyTitle : t.planEdit.page.bodyTitle}
          </label>
          <button type="button" onClick={() => setPreviewing((p) => !p)} aria-pressed={previewing} aria-controls={`${bodyId}-preview`} className="btn btn-ghost btn-sm">
            {previewing ? t.planEdit.form.preview.hide : t.planEdit.form.preview.show}
          </button>
        </div>
        {previewing && <MarkdownPreview id={`${bodyId}-preview`} markdown={body} />}
        <textarea id={bodyId} className="field font-mono text-sm" rows={previewing ? 6 : 14} value={body} disabled={busy || !owned} onChange={(e) => setBody(e.target.value)} aria-describedby={`${bodyId}-help`} />
        <p id={`${bodyId}-help`} className="text-meta text-ink-3">
          {t.planEdit.form.bodyHelp}
        </p>
        {problems.byField.body && <p role="alert" className="text-sm problem">{problems.byField.body}</p>}
      </div>
  );

  return (
    <form onSubmit={(e) => { e.preventDefault(); void save(); }} noValidate aria-label={title} className="grid grid-cols-1 gap-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-display text-xl font-medium text-ink">{title}</h2>
        <Link to={editHref(kind)} className="hit text-sm text-ink-3 hover:text-ink">
          {t.planEdit.backToList(t.planEdit.collections[kind])}
        </Link>
      </div>
      {!owned && <p className="rounded-lg bg-accent-soft px-3 py-2 text-sm text-ink">{t.planEdit.advanced.ownerOnly}</p>}
      {!people.online && <p className="rounded-lg bg-sunken px-3 py-2 text-sm text-ink-2">{t.planEdit.form.offline}</p>}

      {conflict && (
        <ConflictPanel
          differences={differences}
          gone={!conflict.current}
          onKeepMine={() => {
            const next = conflict.current?.updated_at;
            setConflict(null);
            setBase(next);
            // Deleted meanwhile: mine is written whole again.
            const over = conflict.current ? theirs : under;
            setUnder(over);
            void save(next, over);
          }}
          onTakeTheirs={() => {
            const cur = conflict.current;
            setConflict(null);
            setBase(cur?.updated_at);
            const d = theirs;
            setUnder(d);
            setValues(Object.fromEntries(flat.map((f) => [f.key, asText(d[f.key])])));
            setBody(cur?.body ?? "");
            dispatch({ type: "reset", stops: stopsOf(d) });
            setOptions(optionsIn(d));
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

      {(kind === "pages" || kind === "notes") && (
        <div className="grid min-w-0 gap-1">
          <label htmlFor={idOf("path")} className="label mb-0">
            {t.planEdit.page.pathLabel}
          </label>
          <input id={idOf("path")} className="field" value={path} disabled={!isNew || busy} onChange={(e) => setPath(e.target.value)} aria-invalid={problems.byField.path ? true : undefined} aria-describedby={`${idOf("path")}-help`} autoComplete="off" />
          <p id={`${idOf("path")}-help`} className="text-meta text-ink-3">
            {t.planEdit.page.pathHelp}
          </p>
          {problems.byField.path && <p role="alert" className="text-sm problem">{problems.byField.path}</p>}
        </div>
      )}

      {main.length > 0 && fieldGrid(main)}

      {aside && (
        <p className="text-sm text-ink-2">
          {t.planEdit.day.onTheDay}{" "}
          {!isNew && (
            <Link to={`/itinerary/${docKey}`} className="hit font-medium text-accent underline underline-offset-2">
              {t.planEdit.day.openDay}
            </Link>
          )}
        </p>
      )}
      {kind === "days" && !aside && <StopsEditor stops={stops} dispatch={dispatch} errors={problems.byField} />}

      {kind === "changesets" && (
        <section className="grid grid-cols-1 gap-3" aria-labelledby={`${formId}-opts`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 id={`${formId}-opts`} className="font-display text-lg font-medium text-ink">{t.planEdit.changeset.optionsTitle}</h3>
              <p className="text-meta text-ink-3">{t.planEdit.changeset.optionsHelp}</p>
            </div>
            <button type="button" onClick={() => setOptions((o) => [...o, { id: "", title: "", summary: "", affects: "" }])} className="btn btn-secondary btn-sm">
              <Plus size={14} aria-hidden /> {t.planEdit.changeset.addOption}
            </button>
          </div>
          {options.map((o, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: options have no stable key until saved
            <fieldset key={i} className="card grid grid-cols-1 gap-3 p-3 sm:grid-cols-2">
              <legend className="px-1 text-sm font-semibold text-ink">{t.planEdit.changeset.option(i + 1)}</legend>
              {optFields.map((f) => (
                <div key={f.key} className={f.control === "lines" || f.key === "summary" ? "sm:col-span-2" : undefined}>
                  <FieldInput field={f.key === "summary" ? { ...f, control: "longtext" } : f} scope="option" id={idOf(`options.${i}.${f.key}`)} value={o[f.key as keyof OptionDraft] ?? ""} error={problems.byField[`options.${i}.${f.key}`]} onChange={(v) => setOptions((list) => list.map((x, j) => (j === i ? { ...x, [f.key]: v } : x)))} />
                </div>
              ))}
              <div className="sm:col-span-2">
                <button type="button" onClick={() => setOptions((list) => list.filter((_, j) => j !== i))} className="btn btn-ghost btn-sm text-accent">
                  <Trash2 size={14} aria-hidden /> {t.planEdit.changeset.removeOption(i + 1)}
                </button>
              </div>
            </fieldset>
          ))}
        </section>
      )}

      {kind !== "days" && text}
      {(more.length > 0 || kind === "days") && (
        <Disclosure key={`${attempt}-${moreWrong}`} title={t.planEdit.form.more} defaultOpen={moreWrong} className="border-t border-line pt-1">
          <div className="grid grid-cols-1 gap-4">
            {fieldGrid(more)}
            {kind === "days" && text}
          </div>
        </Disclosure>
      )}
      {textMayBeOld && (
        <p role="status" className="rounded-lg bg-sunken px-3 py-2 text-sm text-ink-2">
          {t.planEdit.day.checkText}
        </p>
      )}

      <div className="sticky bottom-[calc(var(--tabbar-h)+env(safe-area-inset-bottom))] z-10 -mx-4 flex flex-wrap items-center justify-end gap-2 border-t border-line bg-paper/95 px-4 py-3 backdrop-blur sm:static sm:mx-0 sm:border-0 sm:bg-transparent sm:px-0">
        {!isNew &&
          owned &&
          (confirmDelete ? (
            <span className="mr-auto flex flex-wrap items-center gap-1">
              <span className="text-sm text-ink-2">{t.planEdit.remove.title(t.planEdit.singular[kind])}</span>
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
        <Link to={editHref(kind)} className="btn btn-ghost">
          {t.common.cancel}
        </Link>
        <button type="submit" disabled={busy || !owned || people.readOnly} className="btn btn-primary">
          {busy ? t.planEdit.form.saving : t.planEdit.form.save}
        </button>
      </div>
    </form>
  );
}

