import clsx from "clsx";
import { type ReactNode, useId, useMemo, useState } from "react";
import { flushSync } from "react-dom";
import { t } from "@/i18n";
import { useDraft } from "@/lib/plan-draft";
import { typedTime } from "@/lib/time-format";
import type { Field } from "@/lib/plan-fields";
import { formFieldLabel } from "@/lib/plan-field-label";
import { cityChoices, itemChoices } from "@/lib/plan-names";
import { ASSISTANT_NAME } from "@/lib/plan-people";
import { nameOfId, useRoster } from "@/lib/roster";
import { ALL, ASSISTANT, formatPeople, GROUP, nameForToken, parsePeople } from "@/shared/plan/people";
import { tripSettings } from "@/shared/trip-settings";

/** The label of a field in this form: the catalogue's name for it (`planFields`), unless this form says it differently (`scope`: a word that tells apart two fields of one name). */
export function fieldLabel(key: string, scope?: string): string {
  const labels = t.planEdit.fields;
  const l = (scope && labels[`${scope}.${key}`]) || labels[key];
  if (!l) return formFieldLabel(key);
  if (typeof l === "string") return l;
  // The money columns are named for their currency in the schema: the first is the trip's own.
  return l(key.endsWith("_usd") ? key.split("_")[1].toUpperCase() : tripSettings().money.localCurrency);
}

export const optionLabel = (v: string): string => t.planEdit.options[v] ?? v;

const helpOf = (key: string, scope?: string): string | undefined => (scope ? t.planEdit.help[`${scope}.${key}`] : undefined) ?? t.planEdit.help[key];

/** What the form needs to know about the plan: the items to point at, the cities, the people on the trip. */
export function usePlanChoices() {
  const { data } = useDraft();
  const roster = useRoster();
  // A person field of the plan holds an account id (src/shared/plan/people.ts): the form offers the trip's members by name and stores their ids.
  return useMemo(() => ({ source: data?.source, cities: data ? cityChoices(data.source) : [], members: roster.flatMap((p) => (p.id ? [{ id: p.id, name: p.name }] : [])) }), [data, roster]);
}

/** What a stored token of a person field is called on screen: a member or a person who left by name, a placeholder by its own name, anyone else "someone". */
const nameOfToken = (token: string): string => nameForToken(token, nameOfId, t.common.someone);
type Member = { id: string; name: string };

interface Props {
  field: Field;
  value: string;
  onChange: (v: string) => void;
  error?: string;
  scope?: string;
  /** A new row, whose status is chosen here, not by the status buttons. */
  isNew?: boolean;
  disabled?: boolean;
  /** Lets the form focus the field an error names. */
  id?: string;
}

const lines = (v: string) => v.split("|").map((s) => s.trim()).filter(Boolean);

/** One field of a form, whatever its control: its label, its help, the control and the server's message for it. */
export function FieldInput({ field, value, onChange, error, scope, isNew, disabled, id }: Props) {
  const auto = useId();
  const inputId = id ?? `f-${auto}`;
  const helpId = `${inputId}-help`;
  const errId = `${inputId}-err`;
  const label = fieldLabel(field.key, scope);
  const help = helpOf(field.key, scope);
  const describedBy = [help ? helpId : "", error ? errId : ""].filter(Boolean).join(" ") || undefined;
  const common = { id: inputId, disabled, "aria-invalid": error ? true : undefined, "aria-describedby": describedBy, "aria-required": field.required || undefined };
  const cls = "field";
  const choices = usePlanChoices();

  let control: ReactNode;
  switch (field.control) {
    case "longtext":
      control = <textarea {...common} className={cls} rows={3} value={value} onChange={(e) => onChange(e.target.value)} />;
      break;
    case "steps":
      control = <StepsBox common={common} className={cls} value={value} onChange={onChange} />;
      break;
    case "date":
      control = <input {...common} className={cls} type="date" value={value} onChange={(e) => onChange(e.target.value)} />;
      break;
    case "time":
      // Text, not a time picker: a plan's time can be "~18:00" or "evening". Typed without a colon ("1830", "6pm"), it is
      // tidied to 18:30 on leaving the box. No numeric keypad: a phone's has no colon.
      control = (
        <input
          {...common}
          className={cls}
          type="text"
          placeholder={t.planEdit.form.timePlaceholder}
          autoComplete="off"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onBlur={(e) => {
            const tidy = typedTime(e.target.value);
            if (tidy !== e.target.value) onChange(tidy);
          }}
          onKeyDown={(e) => {
            // Enter saves without leaving the box: tidy first, then send the form with the tidied time.
            const tidy = typedTime(e.currentTarget.value);
            if (e.key !== "Enter" || tidy === e.currentTarget.value || !e.currentTarget.form) return;
            e.preventDefault();
            const form = e.currentTarget.form;
            flushSync(() => onChange(tidy));
            form.requestSubmit();
          }}
        />
      );
      break;
    case "number":
      control = <input {...common} className={cls} type="text" inputMode="decimal" autoComplete="off" value={value} onChange={(e) => onChange(e.target.value)} />;
      break;
    case "url":
      control = <input {...common} className={cls} type="url" inputMode="url" autoComplete="off" value={value} onChange={(e) => onChange(e.target.value)} />;
      break;
    case "select":
    case "status":
      control = (
        <select {...common} className={cls} value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">{field.required ? t.planEdit.form.chooseOne : t.planEdit.form.notSet}</option>
          {(field.options ?? []).filter((o) => field.control !== "status" || !isNew || !NOT_FOR_NEW.has(o)).map((o) => (
            <option key={o} value={o}>
              {optionLabel(o)}
            </option>
          ))}
          {value && !(field.options ?? []).includes(value) && <option value={value}>{value}</option>}
        </select>
      );
      break;
    case "person": {
      const members = choices.members;
      // What the planner suggested or added is `triage`, a word of the field, not a member.
      const assistant = field.key === "suggested_by" || field.key === "added_by" || field.key === "proposed_by";
      control = (
        <select {...common} className={cls} value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">{t.planEdit.form.notSet}</option>
          {assistant && <option value={ASSISTANT}>{ASSISTANT_NAME}</option>}
          {members.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
          {/* Someone who left, or a placeholder, stays on the row and stays selectable. */}
          {value && value !== ASSISTANT && !members.some((m) => m.id === value) && <option value={value}>{nameOfToken(value)}</option>}
        </select>
      );
      break;
    }
    case "people":
      control = <PeopleBoxes id={inputId} value={value} members={choices.members} allowAll={field.key !== "group"} onChange={onChange} describedBy={describedBy} label={label} />;
      break;
    case "who":
      control = <WhoBoxes id={inputId} value={value} members={choices.members} onChange={onChange} describedBy={describedBy} label={label} />;
      break;
    case "city":
      control = (
        <>
          <input {...common} className={cls} type="text" autoComplete="off" list={`${inputId}-cities`} value={value} onChange={(e) => onChange(e.target.value)} />
          <datalist id={`${inputId}-cities`}>
            {choices.cities.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </datalist>
        </>
      );
      break;
    case "itemref": {
      const list = choices.source ? itemChoices(choices.source, field.refs) : [];
      const groups = [...new Set(list.map((c) => c.coll))];
      control = (
        <select {...common} className={cls} value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">{t.planEdit.form.itemNone}</option>
          {field.key === "overnight" && <option value="in-flight">{t.planEdit.day.inFlight}</option>}
          {groups.map((g) => (
            <optgroup key={g} label={t.planEdit.collections[g]}>
              {list
                .filter((c) => c.coll === g)
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
            </optgroup>
          ))}
          {value && !list.some((c) => c.id === value) && value !== "in-flight" && <option value={value}>{value}</option>}
        </select>
      );
      break;
    }
    case "catalog":
      // The link is made and cleared by the picker (CataloguePicker, drawn by the form above its fields); a form that shows this field shows it as it is.
      control = <input {...common} className={cls} type="text" readOnly value={value} />;
      break;
    case "boolean":
      control = <Box checked={value === "true"} label={label} onChange={(on) => onChange(on ? "true" : "")} />;
      break;
    case "lines":
      control = <textarea {...common} className={cls} rows={3} value={value} onChange={(e) => onChange(e.target.value)} placeholder={t.planEdit.form.linesHelp} />;
      break;
    case "itemrefs":
      control = <ItemRefs id={inputId} value={value} refs={field.refs} onChange={onChange} describedBy={describedBy} label={label} />;
      break;
    default:
      control = <input {...common} className={cls} type="text" autoComplete="off" value={value} onChange={(e) => onChange(e.target.value)} />;
  }

  const group = field.control === "people" || field.control === "who" || field.control === "itemrefs";
  // A checkbox carries its own label.
  if (field.control === "boolean") return <div className="grid min-w-0 gap-1">{control}{help && <p id={helpId} className="text-meta leading-snug text-ink-3">{help}</p>}{error && <p id={errId} role="alert" className="text-sm problem">{error}</p>}</div>;
  return (
    <div className="grid min-w-0 gap-1">
      {group ? (
        <span className="label mb-0" id={`${inputId}-label`}>
          {label}
          {field.required && <Required />}
        </span>
      ) : (
        <label htmlFor={inputId} className="label mb-0">
          {label}
          {field.required && <Required />}
        </label>
      )}
      {control}
      {help && (
        <p id={helpId} className="text-meta leading-snug text-ink-3">
          {help}
        </p>
      )}
      {error && (
        <p id={errId} role="alert" className="text-sm problem">
          {error}
        </p>
      )}
    </div>
  );
}

/** A star for sighted people; the control says `aria-required`, so a screen reader does not hear it twice. */
const Required = () => (
  <span className="ml-1 font-normal text-ink-3" aria-hidden>
    *
  </span>
);

/**
 * "Everyone" (a leg's travelers), or some of the trip's people: stored "all", or their account ids joined with "+". The boxes show names; someone who left
 * or a placeholder already on the row stays in the list. A stop's group has no "everyone": a stop for everyone has no group.
 */
function PeopleBoxes({ id, value, members, allowAll = true, onChange, describedBy, label }: { id: string; value: string; members: Member[]; allowAll?: boolean; onChange: (v: string) => void; describedBy?: string; label: string }) {
  const everyone = allowAll && value.trim() === ALL;
  const chosen = everyone ? [] : parsePeople(value);
  const ids = [...new Set([...members.map((m) => m.id), ...chosen])];
  const set = (list: string[]) => onChange(formatPeople(list));
  return (
    <fieldset id={id} aria-label={label} aria-describedby={describedBy} className="flex min-w-0 flex-wrap gap-x-4 gap-y-1">
      {allowAll && <Box checked={everyone} label={t.planEdit.form.people.everyone} onChange={(on) => onChange(on ? ALL : "")} />}
      {ids.map((p) => (
        <Box key={p} checked={chosen.includes(p)} label={members.find((m) => m.id === p)?.name ?? nameOfToken(p)} onChange={(on) => set(on ? [...chosen, p] : chosen.filter((x) => x !== p))} />
      ))}
    </fieldset>
  );
}

/** One step to a line, stored as "a | b". The box keeps the text as typed (a space, an empty line): only what is stored is tidied. */
function StepsBox({ common, className, value, onChange }: { common: React.ComponentProps<"textarea">; className: string; value: string; onChange: (v: string) => void }) {
  const stored = (text: string) => text.split("\n").map((s) => s.trim()).filter(Boolean).join(" | ");
  const [text, setText] = useState(() => lines(value).join("\n"));
  // Changed from outside ("Use theirs"): show that instead.
  const shown = stored(text) === lines(value).join(" | ") ? text : lines(value).join("\n");
  return (
    <textarea
      {...common}
      className={className}
      rows={4}
      value={shown}
      onChange={(e) => {
        setText(e.target.value);
        onChange(stored(e.target.value));
      }}
      placeholder={t.planEdit.form.stepsHelp}
    />
  );
}

/** Statuses a new row cannot start with: rejecting needs a reason, and a booking in the app is what makes a row booked. */
const NOT_FOR_NEW = new Set(["rejected", "booked", "confirmed"]);

/** Prepare's `who`: all, group, or some people by account id joined with "+". */
function WhoBoxes({ id, value, members, onChange, describedBy, label }: { id: string; value: string; members: Member[]; onChange: (v: string) => void; describedBy?: string; label: string }) {
  const kind = value === ALL || value === GROUP || value === "" ? value || ALL : "some";
  const chosen = kind === "some" ? parsePeople(value) : [];
  const names = [...new Set([...members.map((m) => m.id), ...chosen])];
  return (
    <fieldset id={id} aria-label={label} aria-describedby={describedBy} className="grid min-w-0 gap-2">
      <div className="flex min-w-0 flex-wrap gap-x-4 gap-y-1">
        {(["all", "group", "some"] as const).map((k) => (
          <label key={k} className="inline-flex min-h-11 items-center gap-2 text-sm text-ink">
            <input type="radio" name={`${id}-kind`} checked={kind === k} onChange={() => onChange(k === "some" ? (names[0] ?? "all") : k)} className="size-4" />
            {k === "all" ? t.planEdit.form.people.everyone : k === "group" ? t.planEdit.form.people.group : t.planEdit.form.people.someone}
          </label>
        ))}
      </div>
      {kind === "some" && (
        <div className="flex min-w-0 flex-wrap gap-x-4 gap-y-1">
          {names.map((n) => (
            <Box key={n} checked={chosen.includes(n)} label={members.find((m) => m.id === n)?.name ?? nameOfToken(n)} onChange={(on) => onChange(formatPeople(on ? [...chosen, n] : chosen.filter((x) => x !== n)) || ALL)} />
          ))}
        </div>
      )}
    </fieldset>
  );
}

/** Several items of the plan, chosen by name: the ones chosen are listed with Remove, and a chooser adds another. Stored one id per line. */
function ItemRefs({ id, value, refs, onChange, describedBy, label }: { id: string; value: string; refs?: Field["refs"]; onChange: (v: string) => void; describedBy?: string; label: string }) {
  const { source } = usePlanChoices();
  const list = source ? itemChoices(source, refs) : [];
  const chosen = value.split("\n").map((s) => s.trim()).filter(Boolean);
  const name = (x: string) => list.find((c) => c.id === x)?.name ?? x;
  return (
    <div id={id} role="group" aria-label={label} aria-describedby={describedBy} className="grid min-w-0 gap-2">
      {chosen.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {chosen.map((x) => (
            <li key={x} className="inline-flex items-center gap-1 rounded-full bg-sunken pl-3 text-sm text-ink">
              {name(x)}
              <button type="button" aria-label={t.common.remove + " " + name(x)} onClick={() => onChange(chosen.filter((y) => y !== x).join("\n"))} className="press hit grid size-9 place-items-center text-ink-3 hover:text-accent">
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      <select className="field" aria-label={t.planEdit.stops.pickItems} value="" onChange={(e) => e.target.value && onChange([...chosen, e.target.value].join("\n"))}>
        <option value="">{t.common.add}…</option>
        {list.filter((c) => !chosen.includes(c.id)).map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
    </div>
  );
}

export function Box({ checked, label, onChange, className }: { checked: boolean; label: ReactNode; onChange: (on: boolean) => void; className?: string }) {
  return (
    <label className={clsx("inline-flex min-h-11 items-center gap-2 text-sm text-ink", className)}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="size-4" />
      {label}
    </label>
  );
}
