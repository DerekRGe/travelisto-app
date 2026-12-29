/**
 * The trip's sites to search (decided 2026-12-10, src/shared/trip-sources.ts), on the Trip profile page: the sites planning help looks
 * through for new places and events. An owner adds a site, names it, says which Explore lists it is good for, puts the list in order and
 * removes one; everyone else reads the list. Controlled, like the profile's other fields: the page holds the list and saves it with the
 * rest of the profile (PUT /api/trip/profile), and the Worker's check is the one that counts. An address is checked here as it is added
 * or left, with the same rule, so a mistake is said beside the field before anything is saved.
 */
import { ArrowDown, ArrowUp, ExternalLink, Plus, X } from "lucide-react";
import { useId, useState } from "react";
import { fmtDate } from "@/lib/dates";
import { tripToday } from "@/shared/deadline";
import { iconOnly } from "@/components/ui/iconOnly";
import { DEFAULT_SOURCE_KINDS, normaliseSourceUrl, SOURCE_KINDS, SOURCE_LABEL_MAX, SOURCE_URL_MAX, sourceName, SOURCES_MAX, type SourceKind, type TripSource } from "@/shared/trip-sources";
import type { ProfileText } from "./ProfileFields";

interface Props {
  text: ProfileText;
  value: TripSource[];
  onChange: (next: TripSource[]) => void;
  /** A field's problem in words, by its profile path ("sources.0.url"), or undefined. */
  errorAt?: (path: string) => string | undefined;
  /** False for a traveler, offline, or a read-only trip: the list is read, not changed. */
  canEdit: boolean;
  /** When a run last looked through the list (null: never). Undefined: the Worker did not say, so nothing is shown (roadmap O.10g). */
  lookedAt?: string | null;
}

/** An address already in the list, whatever its spelling. */
const taken = (list: readonly TripSource[], url: string, except = -1) => list.some((s, i) => i !== except && s.url === url);

export function SourcesField({ text, value, onChange, errorAt = () => undefined, canEdit, lookedAt }: Props) {
  const tx = text.sources;
  const id = useId();
  const [url, setUrl] = useState("");
  const [label, setLabel] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  /** Problems found when an address in the list was left, by row. */
  const [rowProblem, setRowProblem] = useState<Record<number, string>>({});
  const full = value.length >= SOURCES_MAX;
  const say = (code: string) => text.errors[code] ?? text.errors.invalid;

  const add = (typed = url) => {
    const r = normaliseSourceUrl(typed);
    if (!r.ok) return setProblem(say(r.code));
    if (taken(value, r.url)) return setProblem(say("duplicate"));
    if (full) return setProblem(tx.full(SOURCES_MAX));
    onChange([...value, { url: r.url, label: label.trim() || null, kinds: [...DEFAULT_SOURCE_KINDS] }]);
    setUrl("");
    setLabel("");
    setProblem(null);
  };
  const enter = (e: React.KeyboardEvent<HTMLInputElement>) => {
    // Enter adds the site; it must not also submit the form around it.
    if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
    e.preventDefault();
    add((document.getElementById(`${id}-url`) as HTMLInputElement | null)?.value ?? url);
  };
  const patch = (i: number, p: Partial<TripSource>) => onChange(value.map((s, j) => (j === i ? { ...s, ...p } : s)));
  const move = (i: number, by: -1 | 1) => {
    const next = [...value];
    const [s] = next.splice(i, 1);
    next.splice(i + by, 0, s);
    setRowProblem({});
    onChange(next);
  };
  /** Leaving an address: tidy it as it will be stored, or say what is wrong with it. */
  const settle = (i: number) => {
    const r = normaliseSourceUrl(value[i].url);
    const words = !r.ok ? say(r.code) : taken(value, r.url, i) ? say("duplicate") : null;
    setRowProblem(({ [i]: _gone, ...rest }) => (words ? { ...rest, [i]: words } : rest));
    if (r.ok && r.url !== value[i].url) patch(i, { url: r.url });
  };
  const toggle = (i: number, k: SourceKind, on: boolean) => {
    const kinds = SOURCE_KINDS.filter((x) => (x === k ? on : value[i].kinds.includes(x)));
    patch(i, { kinds });
  };
  const goodFor = (s: TripSource) => s.kinds.map((k) => tx.kinds[k]).join(", ");

  return (
    <section className="grid gap-4" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`} className="font-display text-xl font-medium text-ink">
        {tx.title}
      </h2>
      <p className="text-ink-2 text-pretty">{tx.lede}</p>
      {lookedAt !== undefined && value.length > 0 && (
        <p data-sources-looked className="-mt-2 text-meta text-ink-3">
          {lookedAt ? tx.looked(fmtDate(tripToday(Date.parse(lookedAt)), true)) : tx.lookedNever}
        </p>
      )}

      {value.length === 0 ? (
        <p className="text-ink-3">{canEdit ? tx.noneOwner : tx.none}</p>
      ) : !canEdit ? (
        <ul className="card divide-y divide-line" aria-label={tx.title}>
          {value.map((s) => (
            <li key={s.url} className="grid gap-0.5 px-4 py-3">
              <a href={s.url} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center gap-1.5 font-medium text-ink underline decoration-line-strong underline-offset-2 [overflow-wrap:anywhere] hover:decoration-ink">
                {sourceName(s)} <ExternalLink size={14} className="shrink-0 text-ink-3" aria-hidden />
              </a>
              <span className="text-meta text-ink-3">
                {tx.goodFor}: {goodFor(s)}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <ol className="grid gap-3" aria-label={tx.title}>
          {value.map((s, i) => {
            const name = sourceName(s) || tx.site(i + 1);
            const urlError = rowProblem[i] ?? errorAt(`sources.${i}.url`);
            const kindsError = errorAt(`sources.${i}.kinds`);
            const labelError = errorAt(`sources.${i}.label`);
            return (
              // The row's place is its key: an address being typed must not remount its own field.
              <li key={i} className="card grid gap-3 p-4" data-testid="source-row">
                <div className="flex items-start gap-2">
                  <div className="grid min-w-0 flex-1 gap-1">
                    <label className="label" htmlFor={`${id}-u${i}`}>
                      {tx.address}
                    </label>
                    <input
                      id={`${id}-u${i}`}
                      className="field"
                      type="text"
                      inputMode="url"
                      autoComplete="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      maxLength={SOURCE_URL_MAX}
                      value={s.url}
                      onChange={(e) => patch(i, { url: e.target.value })}
                      onBlur={() => settle(i)}
                      aria-invalid={Boolean(urlError)}
                      aria-describedby={urlError ? `${id}-u${i}-err` : undefined}
                    />
                    {urlError && (
                      <p id={`${id}-u${i}-err`} role="alert" className="text-sm problem">
                        {urlError}
                      </p>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1 pt-6">
                    <button type="button" className="btn btn-secondary btn-sm" disabled={i === 0} aria-label={tx.moveUp(name)} title={tx.moveUp(name)} {...iconOnly("move")} onClick={() => move(i, -1)}>
                      <ArrowUp size={16} aria-hidden />
                    </button>
                    <button type="button" className="btn btn-secondary btn-sm" disabled={i === value.length - 1} aria-label={tx.moveDown(name)} title={tx.moveDown(name)} {...iconOnly("move")} onClick={() => move(i, 1)}>
                      <ArrowDown size={16} aria-hidden />
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      aria-label={tx.remove(name)}
                      title={tx.remove(name)}
                      {...iconOnly("remove")}
                      onClick={() => {
                        setRowProblem({});
                        onChange(value.filter((_, j) => j !== i));
                      }}
                    >
                      <X size={16} aria-hidden />
                    </button>
                  </div>
                </div>
                <div className="grid gap-1">
                  <label className="label" htmlFor={`${id}-l${i}`}>
                    {tx.label} <span className="font-normal text-ink-3">({text.optional})</span>
                  </label>
                  <input id={`${id}-l${i}`} className="field" autoComplete="off" maxLength={SOURCE_LABEL_MAX} value={s.label ?? ""} onChange={(e) => patch(i, { label: e.target.value === "" ? null : e.target.value })} aria-invalid={Boolean(labelError)} aria-describedby={labelError ? `${id}-l${i}-err` : undefined} />
                  {labelError && (
                    <p id={`${id}-l${i}-err`} role="alert" className="text-sm problem">
                      {labelError}
                    </p>
                  )}
                </div>
                <fieldset className="grid gap-2">
                  <legend className="label">{tx.goodFor}</legend>
                  <div className="flex flex-wrap gap-x-5 gap-y-1">
                    {SOURCE_KINDS.map((k) => (
                      <label key={k} className="inline-flex min-h-11 items-center gap-2">
                        <input type="checkbox" checked={s.kinds.includes(k)} onChange={(e) => toggle(i, k, e.target.checked)} />
                        <span>{tx.kinds[k]}</span>
                      </label>
                    ))}
                  </div>
                  {(kindsError || s.kinds.length === 0) && (
                    <p role="alert" className="text-sm problem">
                      {tx.pickOne}
                    </p>
                  )}
                </fieldset>
              </li>
            );
          })}
        </ol>
      )}

      {canEdit && (
        <div className="grid gap-3 border-t border-line pt-4">
          <div className="grid gap-1">
            <label className="label" htmlFor={`${id}-url`}>
              {tx.addTitle}
            </label>
            <p id={`${id}-url-help`} className="text-meta text-ink-3">
              {tx.addressHelp}
            </p>
            <input
              id={`${id}-url`}
              className="field"
              type="text"
              inputMode="url"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={SOURCE_URL_MAX}
              value={url}
              disabled={full}
              onChange={(e) => {
                setUrl(e.target.value);
                setProblem(null);
              }}
              onKeyDown={enter}
              aria-invalid={Boolean(problem)}
              aria-describedby={`${id}-url-help${problem ? ` ${id}-url-err` : ""}`}
            />
            {problem && (
              <p id={`${id}-url-err`} role="alert" className="text-sm problem">
                {problem}
              </p>
            )}
          </div>
          <div className="grid gap-1">
            <label className="label" htmlFor={`${id}-label`}>
              {tx.label} <span className="font-normal text-ink-3">({text.optional})</span>
            </label>
            <input id={`${id}-label`} className="field" autoComplete="off" maxLength={SOURCE_LABEL_MAX} value={label} disabled={full} onChange={(e) => setLabel(e.target.value)} onKeyDown={enter} />
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" className="btn btn-secondary" disabled={full} onClick={() => add()}>
              <Plus size={16} aria-hidden /> {tx.add}
            </button>
            <span className="text-meta text-ink-3 tabular-nums">{full ? tx.full(SOURCES_MAX) : tx.count(value.length, SOURCES_MAX)}</span>
          </div>
        </div>
      )}
    </section>
  );
}
