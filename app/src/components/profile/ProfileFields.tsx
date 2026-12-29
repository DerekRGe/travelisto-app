/**
 * The trip profile's answers as form fields (roadmap 5.5), shared by the setup form (src/portal/SetupForm.tsx, one section per step) and
 * the owner's Profile page in the trip app (src/pages/ProfilePage.tsx, every section). Controlled: the parent holds the answers
 * (`TripProfileFields`) and the field errors, keyed by the profile's own paths ("essentials.region"). Words come in as `text`, so the
 * portal (which cannot load the trip app's catalogue) and the app give their own language.
 */
import { Plus, X } from "lucide-react";
import { useId, useState } from "react";
import type { profile as ProfileTextEn } from "@/i18n/en/profile";
import { BASES, BUDGETS, DRIVING, GETTING_AROUND, INTERESTS, LODGINGS, MAX_TOP_INTERESTS, MOBILITY, PACES, ROOMS, type TripProfileFields } from "@/shared/trip-profile";
import { isAsked, isShown, type ConditionContext } from "@/shared/profile-conditions";
import { countryName, countryOptions } from "./countries";
import { iconOnly } from "@/components/ui/iconOnly";

export type ProfileText = typeof ProfileTextEn;
export type ProfileSection = "essentials" | "interests" | "style" | "constraints";

interface Props {
  text: ProfileText;
  value: TripProfileFields;
  onChange: (next: TripProfileFields) => void;
  sections: readonly ProfileSection[];
  /** A field's problem in words, by its profile path ("essentials.region"), or undefined. */
  errorAt?: (path: string) => string | undefined;
  /** The trip's currency, for the "big change" amount (asked under Essentials). */
  currency: string;
  /** Section headings (h2, under the page's h1): off in the setup form, where each step is one section with its own heading. */
  headings?: boolean;
  disabled?: boolean;
  /** What the questions that depend on others need besides the answers (roadmap 5.11): how many are going, in the setup form. */
  context?: ConditionContext;
  /** The Profile page: a question holding an answer stays, even when its condition is false, so the owner can see and clear it. A setup drops the answer, so it hides the question. */
  showAnswered?: boolean;
}

const describedBy = (id: string, help: boolean, error: boolean) => [help ? `${id}-help` : null, error ? `${id}-err` : null].filter(Boolean).join(" ") || undefined;

function Labelled({ id, label, help, error, optional, optionalWord, children }: { id: string; label: string; help?: string; error?: string; optional?: boolean; optionalWord: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-1">
      <label className="label" htmlFor={id}>
        {label}
        {optional && optionalWord && <span className="ml-1 font-normal text-ink-3">({optionalWord})</span>}
      </label>
      {help && (
        <p id={`${id}-help`} className="text-meta text-ink-3">
          {help}
        </p>
      )}
      {children}
      {error && (
        <p id={`${id}-err`} role="alert" className="text-sm problem">
          {error}
        </p>
      )}
    </div>
  );
}

/** One of a fixed set of answers, or none: a select with "Not set" first. */
function Pick({ id, label, value, options, words, onChange, error, notSet, optionalWord, disabled }: { id: string; label: string; value: string | null; options: readonly string[]; words: Record<string, string>; onChange: (v: string | null) => void; error?: string; notSet: string; optionalWord: string; disabled?: boolean }) {
  return (
    <Labelled id={id} label={label} error={error} optional optionalWord={optionalWord}>
      <select id={id} className="field" value={value ?? ""} disabled={disabled} onChange={(e) => onChange(e.target.value || null)} aria-invalid={Boolean(error)} aria-describedby={describedBy(id, false, Boolean(error))}>
        <option value="">{notSet}</option>
        {options.map((o) => (
          <option key={o} value={o}>
            {words[o] ?? o}
          </option>
        ))}
      </select>
    </Labelled>
  );
}

/** Free text that may be empty (stored as null). */
function Note({ id, label, help, value, max, onChange, error, optionalWord, long, disabled }: { id: string; label: string; help?: string; value: string | null; max: number; onChange: (v: string | null) => void; error?: string; optionalWord: string; long?: boolean; disabled?: boolean }) {
  const common = { id, className: long ? "field min-h-28" : "field", value: value ?? "", maxLength: max, disabled, onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange(e.target.value === "" ? null : e.target.value), "aria-invalid": Boolean(error), "aria-describedby": describedBy(id, Boolean(help), Boolean(error)) };
  return (
    <Labelled id={id} label={label} help={help} error={error} optional optionalWord={optionalWord}>
      {long ? <textarea {...common} /> : <input {...common} autoComplete="off" />}
    </Labelled>
  );
}

/** A list of short answers, added one at a time and removed by their chip. */
export function ListField({ id, label, help, items, max, each, onChange, error, text, disabled, optional = true }: { id: string; label: string; help?: string; items: string[]; max: number; each: number; onChange: (v: string[]) => void; error?: string; text: ProfileText; disabled?: boolean; /** "(optional)" after the label: off where every answer is optional and the page says so once. */ optional?: boolean }) {
  const [draft, setDraft] = useState("");
  // Enter passes the field's own text: on a phone the key can arrive before the render that holds the last typed letters (roadmap 5.6a).
  const add = (typed = draft) => {
    const v = typed.trim();
    if (v && !items.some((x) => x.toLowerCase() === v.toLowerCase()) && items.length < max) onChange([...items, v]);
    setDraft("");
  };
  return (
    <Labelled id={id} label={label} help={help} error={error} optional={optional} optionalWord={text.optional}>
      <div className="flex gap-2">
        <input
          id={id}
          className="field min-w-0 flex-1"
          value={draft}
          maxLength={each}
          autoComplete="off"
          disabled={disabled || items.length >= max}
          aria-describedby={describedBy(id, Boolean(help), Boolean(error))}
          onChange={(e) => setDraft(e.target.value)}
          enterKeyHint="enter"
          onKeyDown={(e) => {
            // Enter adds the answer; it must not also submit the form around it. An Enter that confirms a phone keyboard's
            // composition (a suggestion, an accent) only ends it.
            if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
            e.preventDefault();
            add(e.currentTarget.value);
          }}
        />
        <button type="button" className="btn btn-secondary" disabled={disabled || items.length >= max} onClick={() => add()} aria-label={`${text.add}: ${label}`}>
          <Plus size={16} aria-hidden /> {text.add}
        </button>
      </div>
      {items.length > 0 && (
        <ul className="flex flex-wrap gap-2" aria-label={label}>
          {items.map((v) => (
            <li key={v} className="chip">
              <span className="[overflow-wrap:anywhere]">{v}</span>
              <button type="button" className="ml-1 inline-flex items-center" disabled={disabled} aria-label={text.remove(v)} title={text.remove(v)} {...iconOnly("remove")} onClick={() => onChange(items.filter((x) => x !== v))}>
                <X size={14} aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
    </Labelled>
  );
}

/** Passport nationalities as country chips, picked from the countries the browser can name: up to three. */
export function NationalityField({ id, label, help, value, onChange, error, text, locale, disabled }: { id: string; label: string; help?: string; value: string[]; onChange: (v: string[]) => void; error?: string; text: ProfileText; locale: string; disabled?: boolean }) {
  const options = countryOptions(locale);
  return (
    <Labelled id={id} label={label} help={help} error={error} optional optionalWord={text.optional}>
      <select
        id={id}
        className="field"
        value=""
        disabled={disabled || value.length >= 3}
        aria-describedby={describedBy(id, Boolean(help), Boolean(error))}
        onChange={(e) => {
          const c = e.target.value;
          if (c && !value.includes(c) && value.length < 3) onChange([...value, c]);
        }}
      >
        <option value="">{value.length ? text.addNationality : text.nationalityNone}</option>
        {options.map(([code, name]) => (
          <option key={code} value={code} disabled={value.includes(code)}>
            {name}
          </option>
        ))}
      </select>
      {value.length > 0 && (
        <ul className="flex flex-wrap gap-2" aria-label={label}>
          {value.map((c) => (
            <li key={c} className="chip">
              {countryName(c, locale)}
              <button type="button" className="ml-1 inline-flex items-center" disabled={disabled} aria-label={text.removeNationality(countryName(c, locale))} title={text.removeNationality(countryName(c, locale))} {...iconOnly("remove")} onClick={() => onChange(value.filter((x) => x !== c))}>
                <X size={14} aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
    </Labelled>
  );
}

export function ProfileFields({ text: tx, value: v, onChange, sections, errorAt = () => undefined, currency, headings = true, disabled, context, showAnswered }: Props) {
  const id = useId();
  const set = <K extends keyof TripProfileFields>(k: K, patch: Partial<TripProfileFields[K] & object>) => onChange({ ...v, [k]: { ...(v[k] as object), ...patch } });
  // Every answer here is optional, and the step or the page says so once: no "(optional)" on each label (roadmap D.13, O-F18).
  const o = "";
  const heading = (words: string) => (headings ? <h2 className="font-display text-xl font-medium text-ink">{words}</h2> : null);
  const list = { text: tx, disabled, optional: false };
  const shown = (path: string) => (showAnswered ? isAsked(path, v, context) : isShown(path, v, context));
  const topFull = v.interests.top.length >= MAX_TOP_INTERESTS;

  return (
    <div className="grid gap-8">
      {sections.includes("essentials") && (
        <section className="grid gap-4">
          {heading(tx.sections.essentials)}
          <Note id={`${id}-region`} label={tx.region} help={tx.regionHelp} value={v.essentials.region} max={120} onChange={(x) => set("essentials", { region: x })} error={errorAt("essentials.region")} optionalWord={o} disabled={disabled} />
          <Labelled id={`${id}-days`} label={tx.lengthDays} help={tx.lengthDaysHelp} error={errorAt("essentials.lengthDays")} optional optionalWord={o}>
            <input
              id={`${id}-days`}
              className="field max-w-40"
              type="number"
              inputMode="numeric"
              min={1}
              max={365}
              disabled={disabled}
              value={v.essentials.lengthDays ?? ""}
              onChange={(e) => set("essentials", { lengthDays: e.target.value === "" ? null : Math.round(Number(e.target.value)) })}
              aria-invalid={Boolean(errorAt("essentials.lengthDays"))}
              aria-describedby={describedBy(`${id}-days`, true, Boolean(errorAt("essentials.lengthDays")))}
            />
          </Labelled>
          <Pick id={`${id}-budget`} label={tx.budget} value={v.essentials.budget} options={BUDGETS} words={tx.budgets} onChange={(x) => set("essentials", { budget: x as TripProfileFields["essentials"]["budget"] })} error={errorAt("essentials.budget")} notSet={tx.notSet} optionalWord={o} disabled={disabled} />
          <Note id={`${id}-bnote`} label={tx.budgetNote} help={tx.budgetNoteHelp} value={v.essentials.budgetNote} max={300} onChange={(x) => set("essentials", { budgetNote: x })} error={errorAt("essentials.budgetNote")} optionalWord={o} disabled={disabled} />
          <ListField id={`${id}-dep`} label={tx.departureCities} help={tx.departureCitiesHelp} items={v.essentials.departureCities} max={10} each={60} onChange={(x) => set("essentials", { departureCities: x })} error={errorAt("essentials.departureCities")} {...list} />
          <Labelled id={`${id}-big`} label={`${tx.bigChange} (${currency})`} help={tx.bigChangeHelp} error={errorAt("bigChange.amount") ?? errorAt("bigChange")} optional optionalWord={o}>
            <input
              id={`${id}-big`}
              className="field max-w-48"
              type="number"
              inputMode="decimal"
              min={0}
              disabled={disabled}
              value={v.bigChange?.amount ?? ""}
              onChange={(e) => onChange({ ...v, bigChange: e.target.value === "" ? null : { amount: Number(e.target.value), currency: v.bigChange?.currency ?? currency } })}
              aria-invalid={Boolean(errorAt("bigChange.amount"))}
              aria-describedby={describedBy(`${id}-big`, true, Boolean(errorAt("bigChange.amount")))}
            />
          </Labelled>
        </section>
      )}

      {sections.includes("interests") && (
        <section className="grid gap-4">
          {heading(tx.sections.interests)}
          {/* The order is the answer: each pick carries its number, and the picks are read back in order above the list (P-F14). */}
          <fieldset className="grid gap-2">
            <legend className="label">{tx.interestsLede(MAX_TOP_INTERESTS)}</legend>
            <p className="min-h-5 text-sm text-ink-2" aria-live="polite" data-testid="interests-order">
              {v.interests.top.length > 0 && tx.topOrder(v.interests.top.map((k) => tx.interests[k]).join(", "))} {topFull ? tx.topLimit(MAX_TOP_INTERESTS) : ""}
            </p>
            <div className="grid gap-2 sm:grid-cols-2">
              {INTERESTS.map((k) => {
                const rank = v.interests.top.indexOf(k) + 1;
                return (
                  <label key={k} className="choice has-[:disabled]:cursor-default has-[:disabled]:opacity-60">
                    <input type="checkbox" checked={rank > 0} disabled={disabled || (rank === 0 && topFull)} onChange={(e) => set("interests", { top: e.target.checked ? [...v.interests.top, k] : v.interests.top.filter((x) => x !== k) })} />
                    <span className="min-w-0 flex-1">{tx.interests[k]}</span>
                    {rank > 0 && (
                      <span aria-hidden className="grid size-6 flex-none place-items-center rounded-full bg-ink text-xs font-semibold text-paper">
                        {rank}
                      </span>
                    )}
                  </label>
                );
              })}
            </div>
            {errorAt("interests.top") && (
              <p role="alert" className="text-sm problem">
                {errorAt("interests.top")}
              </p>
            )}
          </fieldset>
          <Note id={`${id}-extra`} label={tx.extra} value={v.interests.extra} max={300} onChange={(x) => set("interests", { extra: x })} error={errorAt("interests.extra")} optionalWord={o} disabled={disabled} />
        </section>
      )}

      {sections.includes("style") && (
        <section className="grid gap-4">
          {heading(tx.sections.style)}
          <Pick id={`${id}-pace`} label={tx.pace} value={v.style.pace} options={PACES} words={tx.paces} onChange={(x) => set("style", { pace: x as TripProfileFields["style"]["pace"] })} error={errorAt("style.pace")} notSet={tx.notSet} optionalWord={o} disabled={disabled} />
          <div className="grid gap-4 sm:grid-cols-2">
            <Pick id={`${id}-bases`} label={tx.bases} value={v.style.bases} options={BASES} words={tx.basesOptions} onChange={(x) => set("style", { bases: x as TripProfileFields["style"]["bases"] })} error={errorAt("style.bases")} notSet={tx.notSet} optionalWord={o} disabled={disabled} />
            <Pick id={`${id}-lodging`} label={tx.lodging} value={v.style.lodging} options={LODGINGS} words={tx.lodgings} onChange={(x) => set("style", { lodging: x as TripProfileFields["style"]["lodging"] })} error={errorAt("style.lodging")} notSet={tx.notSet} optionalWord={o} disabled={disabled} />
            <Pick id={`${id}-around`} label={tx.gettingAround} value={v.style.gettingAround} options={GETTING_AROUND} words={tx.gettingAroundOptions} onChange={(x) => set("style", { gettingAround: x as TripProfileFields["style"]["gettingAround"] })} error={errorAt("style.gettingAround")} notSet={tx.notSet} optionalWord={o} disabled={disabled} />
            {shown("style.rooms") && <Pick id={`${id}-rooms`} label={tx.rooms} value={v.style.rooms} options={ROOMS} words={tx.roomsOptions} onChange={(x) => set("style", { rooms: x as TripProfileFields["style"]["rooms"] })} error={errorAt("style.rooms")} notSet={tx.notSet} optionalWord={o} disabled={disabled} />}
          </div>
          {shown("essentials.driving") && <Pick id={`${id}-drive`} label={tx.driving} value={v.essentials.driving} options={DRIVING} words={tx.drivings} onChange={(x) => set("essentials", { driving: x as TripProfileFields["essentials"]["driving"] })} error={errorAt("essentials.driving")} notSet={tx.notSet} optionalWord={o} disabled={disabled} />}
          <Note id={`${id}-snote`} label={tx.styleNote} value={v.style.note} max={300} onChange={(x) => set("style", { note: x })} error={errorAt("style.note")} optionalWord={o} disabled={disabled} />
        </section>
      )}

      {sections.includes("constraints") && (
        <section className="grid gap-4">
          {heading(tx.sections.constraints)}
          <Pick id={`${id}-mob`} label={tx.mobility} value={v.constraints.mobility} options={MOBILITY} words={tx.mobilities} onChange={(x) => set("constraints", { mobility: x as TripProfileFields["constraints"]["mobility"] })} error={errorAt("constraints.mobility")} notSet={tx.notSet} optionalWord={o} disabled={disabled} />
          {shown("constraints.mobilityNote") && <Note id={`${id}-mnote`} label={tx.mobilityNote} value={v.constraints.mobilityNote} max={300} onChange={(x) => set("constraints", { mobilityNote: x })} error={errorAt("constraints.mobilityNote")} optionalWord={o} disabled={disabled} />}
          <ListField id={`${id}-food`} label={tx.food} help={tx.foodHelp} items={v.constraints.food} max={10} each={80} onChange={(x) => set("constraints", { food: x })} error={errorAt("constraints.food")} {...list} />
          <ListField id={`${id}-must`} label={tx.mustDos} help={tx.mustDosHelp} items={v.constraints.mustDos} max={20} each={120} onChange={(x) => set("constraints", { mustDos: x })} error={errorAt("constraints.mustDos")} {...list} />
          <ListField id={`${id}-no`} label={tx.hardNos} help={tx.hardNosHelp} items={v.constraints.hardNos} max={20} each={120} onChange={(x) => set("constraints", { hardNos: x })} error={errorAt("constraints.hardNos")} {...list} />
          <Note id={`${id}-notes`} label={tx.notes} help={tx.notesHelp} value={v.constraints.notes} max={1000} onChange={(x) => set("constraints", { notes: x })} error={errorAt("constraints.notes")} optionalWord={o} long disabled={disabled} />
        </section>
      )}
    </div>
  );
}
