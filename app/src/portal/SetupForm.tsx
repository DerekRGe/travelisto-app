import { Plus, X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { ASSISTANT_DISPLAY_NAME } from "@/lib/assistant";
import { LANGS, nativeName } from "@/shared/languages";
import { NationalityField, ProfileFields } from "@/components/profile/ProfileFields";
import { countryName } from "@/components/profile/countries";
import { FilePicker, LinkAdder } from "@/components/profile/Resources";
import type { GalleryLook, NewTripSetup } from "@/shared/portal";
import { SETUP_ROLES, type AddressCheck, type CreatedTrip } from "@/shared/trip-setup";
import { ApiError, portalApi } from "./api";
import { addressState, conditionContext, currencies, currencyName, currencyReasons, initialState, OPTIONAL_STEPS, PROFILE_STEPS, profileErrorKey, STEPS, stepErrors, stepOfField, suggestAddress, timeZones, toInput, tripCurrency, tripCurrencyList, visibleProfile, type FormState, type StepKey } from "./form-state";
import { MAX_TRIP_CURRENCIES } from "@/shared/trip-settings";
import { clearDraft, loadDraft, saveDraft } from "./form-draft";
import { ThemeChoice } from "./ThemeChoice";
import { formatDateRange, newTripText, portalLocale, profileText, text } from "./text";
import { iconOnly } from "@/components/ui/iconOnly";

type Errors = Record<string, string>;

/** A field's problem in words: the check's code looked up in the form's text, a generic line for a code it has no words for. */
const say = (code: string | undefined): string | undefined => {
  if (!code) return undefined;
  const t = newTripText().errors as Record<string, string>;
  return t[code] ?? t.invalid;
};

/** The look step's problem in words: the form's field errors for the theme (a pair of colours that does not read, a value not allowed). */
const lookError = (errors: Record<string, string>): string | undefined => {
  const key = Object.keys(errors).find((k) => k === "theme" || k.startsWith("theme."));
  return key ? (newTripText().lookErrors[errors[key]] ?? newTripText().lookErrors.invalid) : undefined;
};

/** One labelled control with its help and its error beside it. */
function Field({ label, help, error, optional, children, htmlFor }: { label: string; help?: string; error?: string; optional?: boolean; htmlFor: string; children: React.ReactNode }) {
  const t = newTripText();
  return (
    <div className="grid gap-1">
      <label className="label" htmlFor={htmlFor}>
        {label}
        {optional && <span className="ml-1 font-normal text-ink-3">({t.optional})</span>}
      </label>
      {help && (
        <p id={`${htmlFor}-help`} className="text-meta text-ink-3">
          {help}
        </p>
      )}
      {children}
      {error && (
        <p id={`${htmlFor}-err`} role="alert" className="text-sm problem">
          {error}
        </p>
      )}
    </div>
  );
}

const describedBy = (id: string, help: boolean, error: boolean) => [help ? `${id}-help` : null, error ? `${id}-err` : null].filter(Boolean).join(" ") || undefined;

interface Props {
  setup: NewTripSetup;
  looksFailed: boolean;
  /** `byHand`: no assistant will work on this trip, so the page after promises none of its work. */
  onCreated: (trip: CreatedTrip, byHand: boolean) => void;
}

const isProfileStep = (k: StepKey): k is (typeof PROFILE_STEPS)[number] => (PROFILE_STEPS as readonly string[]).includes(k);

/** The setup form: small steps, the answers kept as the person moves back and forth, a review before anything is made. */
export function SetupForm({ setup, looksFailed, onCreated }: Props) {
  const t = newTripText();
  // The answers and the step are kept for this tab (form-draft.ts): a language switch or a reload brings them back.
  const [draft] = useState(loadDraft);
  const [s, setS] = useState<FormState>(() => draft?.s ?? initialState());
  const [step, setStep] = useState<StepKey>(draft?.step ?? "trip");
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** The address step's Next: on once the address is well formed and its check has answered (it is not taken or kept). */
  const [addressReady, setAddressReady] = useState(false);
  /** Files picked on the "Links and files" step: sent one by one once the trip exists (roadmap 5.6). */
  const [files, setFiles] = useState<File[]>([]);
  /** Files were added before a reload: a file is not kept, so the person is told to add it again. */
  const [filesLost, setFilesLost] = useState(draft?.hadFiles === true);
  /** Looks the person saved to the gallery while making this trip: they join the list at once. */
  const [saved, setSaved] = useState<GalleryLook[]>([]);
  const allLooks = [...setup.looks, ...saved];
  // The trip's own choice of the assistant (roadmap G.11): counted only where it is asked, so a kept draft cannot send it elsewhere.
  const offered = setup.assistant_choice === true;
  const assistantOff = offered && s.assistantOff === true;
  /** No assistant for this trip, the host's doing or the person's: the form promises none of its work. */
  const byHand = setup.by_hand === true || assistantOff;
  const heading = useRef<HTMLHeadingElement>(null);
  /** The trip is made: the draft is cleared and must not be written again. */
  const done = useRef(false);
  // The address follows the name until the person types in it.
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setS((x) => ({ ...x, [k]: v, ...(k === "name" && !x.addressTouched ? { address: suggestAddress(String(v)) } : {}) }));
  const idx = STEPS.indexOf(step);
  const blank = useRef(JSON.stringify(initialState()));
  const started = step !== "trip" || JSON.stringify(s) !== blank.current;
  useEffect(() => {
    if (done.current) return;
    if (started) saveDraft({ s, step, hadFiles: files.length > 0 || filesLost });
  }, [s, step, files, started, filesLost]);
  const startAgain = () => {
    clearDraft();
    setS(initialState());
    setStep("trip");
    setFiles([]);
    setFilesLost(false);
    setErrors({});
    setFormError(null);
    focusAfter.current = () => heading.current;
  };

  // Where the focus goes once the step on screen has rendered. It moves in the commit that shows the step, never a frame
  // later: by then the person (or a test) may be typing in the new step's first field, and the keys would go to the heading.
  const focusAfter = useRef<(() => HTMLElement | null) | null>(null);
  useLayoutEffect(() => {
    const target = focusAfter.current;
    if (!target) return;
    focusAfter.current = null;
    target()?.focus();
  });
  const go = (to: StepKey) => {
    setErrors({});
    setFormError(null);
    setStep(to);
    // A new step starts at its heading, so a keyboard or screen-reader user is where the page is.
    focusAfter.current = () => heading.current;
  };
  const focusFirstError = () => {
    focusAfter.current = () => document.querySelector<HTMLElement>('[aria-invalid="true"]');
  };
  const next = (addressOk = true) => {
    const e = stepErrors(s, step);
    if (Object.keys(e).length || !addressOk) {
      setErrors(e);
      focusFirstError();
      return;
    }
    go(STEPS[idx + 1]);
  };
  const optional = OPTIONAL_STEPS.includes(step);
  /** From a step that starts answered, straight to the review: the step's own answers are still checked first. */
  const toReview = () => {
    const e = stepErrors(s, step);
    if (Object.keys(e).length) {
      setErrors(e);
      focusFirstError();
      return;
    }
    go("review");
  };

  const create = async () => {
    // Every step again: the review is the last chance, and a step skipped by the keyboard cannot slip through.
    const all = stepErrors(s, "review");
    if (Object.keys(all).length) {
      const first = Object.keys(all)[0];
      setErrors(all);
      setFormError(t.formErrors.invalid);
      setStep(stepOfField(first));
      focusFirstError();
      return;
    }
    setBusy(true);
    setFormError(null);
    try {
      const trip = await portalApi.createTrip(toInput({ ...s, assistantOff }));
      let filesFailed = 0;
      for (const f of files) {
        try {
          await portalApi.addFile(trip.id, f);
        } catch {
          filesFailed++;
        }
      }
      done.current = true;
      clearDraft();
      onCreated(filesFailed ? { ...trip, filesFailed } : trip, byHand);
    } catch (e) {
      const code = e instanceof ApiError ? e.code : "network";
      const fields = e instanceof ApiError ? e.fields : undefined;
      if (fields && Object.keys(fields).length) {
        setErrors(fields);
        setStep(stepOfField(Object.keys(fields)[0]));
        focusFirstError();
      } else if (code === "address_taken" || code === "address_reserved" || code === "address_invalid") {
        setErrors({ address: code === "address_taken" ? "taken" : code === "address_reserved" ? "reserved" : "characters" });
        setStep("address");
      }
      const words = t.formErrors as Record<string, string>;
      setFormError(words[code ?? "failed"] ?? words.failed);
      setBusy(false);
    }
  };

  return (
    <form
      className="grid gap-5"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (step === "review") void create();
        else next(step !== "address" || addressReady);
      }}
    >
      <div>
        <p className="text-meta text-ink-3" id="step-of">
          {t.stepOf(idx + 1, STEPS.length, t.steps[step])}
        </p>
        <div className="mt-1.5 flex gap-1" aria-hidden>
          {STEPS.map((k, i) => (
            <span key={k} className={`h-1 flex-1 rounded-full ${i <= idx ? "bg-accent" : "bg-line"}`} />
          ))}
        </div>
        <h2 ref={heading} tabIndex={-1} className="mt-3 font-display text-lead font-semibold text-ink outline-none">
          {t.steps[step]}
          {optional && <span className="ml-2 font-sans text-sm font-normal text-ink-3">({t.optional})</span>}
        </h2>
        {started && (
          <p className="mt-1 text-meta text-ink-3">
            {t.keptLine}{" "}
            <button type="button" className="hit text-ink underline underline-offset-2" onClick={startAgain}>
              {t.startAgain}
            </button>
          </p>
        )}
        {filesLost && files.length === 0 && step === "resources" && <p className="mt-1 text-meta text-ink-2" role="status">{t.filesAgain}</p>}
      </div>

      {step === "trip" && <TripStep s={s} set={set} errors={errors} assistantChoice={offered} />}
      {step === "when" && <WhenStep s={s} set={set} errors={errors} />}
      {step === "who" && <WhoStep s={s} set={set} setS={setS} errors={errors} />}
      {step === "money" && <MoneyStep s={s} set={set} setS={setS} errors={errors} rateCodes={setup.rateCurrencies ?? null} />}
      {step === "resources" && <ResourcesStep s={s} set={set} errors={errors} files={files} setFiles={setFiles} byHand={byHand} />}
      {isProfileStep(step) && (
        <ProfileFields text={profileText(byHand)} value={s.profile} onChange={(p) => set("profile", p)} sections={[step]} errorAt={(path) => say(profileErrorKey(errors, path))} currency={tripCurrency(s, portalLocale())} headings={false} context={conditionContext(s)} />
      )}
      {step === "look" && (
        <ThemeChoice
          looks={allLooks}
          onSaved={(l) => setSaved((x) => [...x, l])}
          value={s.theme}
          custom={s.customTheme}
          onChange={(id, custom) => setS((x) => ({ ...x, theme: id, customTheme: custom }))}
          failed={looksFailed}
          error={lookError(errors)}
        />
      )}
      {step === "address" && <AddressStep s={s} set={set} parent={setup.parent} errors={errors} onReady={setAddressReady} onNext={() => next(true)} />}
      {step === "review" && <Review s={s} assistantChoice={offered} looks={allLooks} parent={setup.parent} onEdit={go} filesNames={files.map((f) => f.name)} />}

      {formError && (
        <p role="alert" className="problem-box p-3 text-sm problem">
          {formError}
        </p>
      )}

      {/* One footer on every step, kept in view: Back at the start, the step's way on at the end, and from a step that starts answered a
          way straight to the review beside it (roadmap D.13, P-F13 and P-F16). */}
      <div className="sticky bottom-0 z-10 flex flex-wrap items-center gap-3 border-t border-line bg-paper/95 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur" data-testid="form-footer">
        {idx > 0 && (
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => go(STEPS[idx - 1])}>
            {t.previous}
          </button>
        )}
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
          {optional && (
            <button type="button" className="btn btn-ghost" onClick={toReview}>
              {t.skipToReview}
            </button>
          )}
          {step === "review" ? (
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? t.creating : t.create}
            </button>
          ) : (
            <button type="submit" className="btn btn-primary" disabled={step === "address" && !addressReady}>
              {t.next}
            </button>
          )}
        </div>
      </div>
    </form>
  );
}

type StepProps = { s: FormState; set: <K extends keyof FormState>(k: K, v: FormState[K]) => void; errors: Errors };

function TripStep({ s, set, errors, assistantChoice }: StepProps & { assistantChoice: boolean }) {
  const t = newTripText();
  const id = useId();
  const [draft, setDraft] = useState("");
  // Enter passes the field's own text (see ListField, src/components/profile/ProfileFields.tsx).
  const addPlace = (typed = draft) => {
    const v = typed.trim();
    if (v && !s.places.includes(v) && s.places.length < 10) set("places", [...s.places, v]);
    setDraft("");
  };
  const e = (k: string) => say(errors[k]);
  return (
    <div className="grid gap-4">
      <Field label={t.name} help={t.nameHelp} error={e("name")} htmlFor={`${id}-name`}>
        <input id={`${id}-name`} className="field" value={s.name} maxLength={80} autoComplete="off" onChange={(x) => set("name", x.target.value)} aria-invalid={Boolean(e("name"))} aria-describedby={describedBy(`${id}-name`, true, Boolean(e("name")))} />
      </Field>
      <Field label={t.shortName} help={t.shortNameHelp} optional error={e("shortName")} htmlFor={`${id}-short`}>
        <input id={`${id}-short`} className="field" value={s.shortName} maxLength={24} autoComplete="off" onChange={(x) => set("shortName", x.target.value)} aria-invalid={Boolean(e("shortName"))} aria-describedby={describedBy(`${id}-short`, true, Boolean(e("shortName")))} />
      </Field>
      <Field label={t.country} error={e("where.country")} htmlFor={`${id}-country`}>
        <input id={`${id}-country`} className="field" value={s.country} maxLength={80} autoComplete="country-name" onChange={(x) => set("country", x.target.value)} aria-invalid={Boolean(e("where.country"))} aria-describedby={describedBy(`${id}-country`, false, Boolean(e("where.country")))} />
      </Field>
      <div className="grid gap-1">
        <label className="label" htmlFor={`${id}-place`}>
          {t.places} <span className="font-normal text-ink-3">({t.optional})</span>
        </label>
        <p id={`${id}-place-help`} className="text-meta text-ink-3">
          {t.placesHelp}
        </p>
        <div className="flex gap-2">
          <input
            id={`${id}-place`}
            className="field min-w-0 flex-1"
            value={draft}
            maxLength={60}
            autoComplete="off"
            aria-describedby={`${id}-place-help`}
            onChange={(x) => setDraft(x.target.value)}
            enterKeyHint="enter"
            onKeyDown={(x) => {
              // Enter adds the place; it must not also move the form to the next step. An Enter that ends a composition only ends it.
              if (x.key !== "Enter" || x.nativeEvent.isComposing) return;
              x.preventDefault();
              addPlace(x.currentTarget.value);
            }}
          />
          <button type="button" className="btn btn-secondary" onClick={() => addPlace()}>
            <Plus size={16} aria-hidden /> {t.addPlace}
          </button>
        </div>
        {s.places.length === 0 ? (
          <p className="text-meta text-ink-3">{t.noPlaces}</p>
        ) : (
          <ul className="flex flex-wrap gap-2" aria-label={t.places}>
            {s.places.map((p) => (
              <li key={p} className="chip">
                {p}
                <button type="button" className="ml-1 inline-flex items-center" aria-label={t.removePlace(p)} title={t.removePlace(p)} {...iconOnly("remove")} onClick={() => set("places", s.places.filter((x) => x !== p))}>
                  <X size={14} aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        )}
        {e("where.places") && (
          <p role="alert" className="text-sm problem">
            {e("where.places")}
          </p>
        )}
      </div>
      {/* About the trip, not its people: asked here rather than under Who (P-F17). */}
      <fieldset className="grid gap-2">
        <legend className="label">{t.languages}</legend>
        <p className="text-meta text-ink-3">{t.languagesHelp}</p>
        <div className="grid gap-2 sm:grid-cols-2">
          {LANGS.map((l) => (
            <label key={l} className="choice">
              <input type="checkbox" checked={s.languages.includes(l)} onChange={(x) => set("languages", x.target.checked ? [...s.languages, l] : s.languages.filter((v) => v !== l))} />
              <span className="font-semibold" lang={l}>
                {nativeName(l)}
              </span>
            </label>
          ))}
        </div>
        {e("languages") && (
          <p role="alert" className="text-sm problem" aria-live="polite">
            {e("languages")}
          </p>
        )}
      </fieldset>
      {/* Asked early (roadmap G.11): the steps after it word themselves for who does the planning. */}
      {assistantChoice && (
        <fieldset className="grid gap-2" aria-describedby={`${id}-assistant-help`}>
          <legend className="label">{t.assistantQuestion(ASSISTANT_DISPLAY_NAME)}</legend>
          <p id={`${id}-assistant-help`} className="text-meta text-ink-3">
            {t.assistantHelp}
          </p>
          <div className="grid gap-2 sm:grid-cols-2">
            {([false, true] as const).map((off) => (
              <label key={String(off)} className="choice">
                <input type="radio" name={`${id}-assistant`} checked={s.assistantOff === off} onChange={() => set("assistantOff", off)} />
                <span className="font-semibold">{off ? t.assistantNo : t.assistantYes(ASSISTANT_DISPLAY_NAME)}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}
    </div>
  );
}

function WhenStep({ s, set, errors }: StepProps) {
  const t = newTripText();
  const id = useId();
  const e = (k: string) => say(errors[k]);
  const zones = timeZones(s.timeZone);
  return (
    <div className="grid gap-4">
      <fieldset className="grid gap-2">
        <legend className="label">{t.whenKind}</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {(["dates", "unsure"] as const).map((k) => (
            <label key={k} className="choice">
              <input type="radio" name={`${id}-kind`} checked={s.whenKind === k} onChange={() => set("whenKind", k)} />
              <span className="font-semibold">{k === "dates" ? t.whenDates : t.whenUnsure}</span>
            </label>
          ))}
        </div>
      </fieldset>
      {s.whenKind === "unsure" && <p className="text-meta text-ink-3">{t.whenUnsureHelp}</p>}
      <div className="grid gap-4 sm:grid-cols-2">
        {s.whenKind === "dates" ? (
          <>
            <Field label={t.start} error={e("when.start")} htmlFor={`${id}-start`}>
              <input id={`${id}-start`} className="field" type="date" value={s.start} onChange={(x) => set("start", x.target.value)} aria-invalid={Boolean(e("when.start"))} aria-describedby={describedBy(`${id}-start`, false, Boolean(e("when.start")))} />
            </Field>
            <Field label={t.end} error={e("when.end")} htmlFor={`${id}-end`}>
              <input id={`${id}-end`} className="field" type="date" value={s.end} min={s.start || undefined} onChange={(x) => set("end", x.target.value)} aria-invalid={Boolean(e("when.end"))} aria-describedby={describedBy(`${id}-end`, false, Boolean(e("when.end")))} />
            </Field>
          </>
        ) : (
          <>
            <Field label={t.windowStart} error={e("when.windowStart")} htmlFor={`${id}-ws`}>
              <input id={`${id}-ws`} className="field" type="date" value={s.windowStart} onChange={(x) => set("windowStart", x.target.value)} aria-invalid={Boolean(e("when.windowStart"))} aria-describedby={describedBy(`${id}-ws`, false, Boolean(e("when.windowStart")))} />
            </Field>
            <Field label={t.windowEnd} error={e("when.windowEnd")} htmlFor={`${id}-we`}>
              <input id={`${id}-we`} className="field" type="date" value={s.windowEnd} min={s.windowStart || undefined} onChange={(x) => set("windowEnd", x.target.value)} aria-invalid={Boolean(e("when.windowEnd"))} aria-describedby={describedBy(`${id}-we`, false, Boolean(e("when.windowEnd")))} />
            </Field>
          </>
        )}
      </div>
      <Field label={t.timeZone} help={t.timeZoneHelp} error={e("timeZone")} htmlFor={`${id}-tz`}>
        <select id={`${id}-tz`} className="field" value={s.timeZone} onChange={(x) => set("timeZone", x.target.value)} aria-invalid={Boolean(e("timeZone"))} aria-describedby={describedBy(`${id}-tz`, true, Boolean(e("timeZone")))}>
          {zones.map((z) => (
            <option key={z} value={z}>
              {z.replaceAll("_", " ")}
            </option>
          ))}
        </select>
      </Field>
    </div>
  );
}

/**
 * The trip's currencies (roadmap D.3): its own currency (where it goes: guessed from the country typed in, until chosen), and the
 * list prices can be shown and amounts entered in, proposed from each traveler's passport for the creator to confirm. A currency the
 * exchange-rate source has no daily rate for is said so in words: prices cannot be shown in it.
 */
function MoneyStep({ s, setS, errors, rateCodes }: StepProps & { setS: React.Dispatch<React.SetStateAction<FormState>>; rateCodes: string[] | null }) {
  const t = newTripText();
  const id = useId();
  const locale = portalLocale();
  const e = (k: string) => say(errors[k]);
  const own = tripCurrency(s, locale);
  const chosen = tripCurrencyList(s, locale);
  const reasons = currencyReasons(s, t.you, locale);
  const shown = [...new Set([...chosen, ...reasons.keys()])];
  const [extra, setExtra] = useState("");
  const noRate = (c: string) => Boolean(rateCodes && c !== own && !(rateCodes.includes(c) && rateCodes.includes(own)));
  const toggle = (c: string, on: boolean) =>
    setS((x) => {
      const list = tripCurrencyList(x, locale);
      return { ...x, currenciesTouched: true, currencies: on ? [...list, c] : list.filter((v) => v !== c) };
    });
  const addExtra = () => {
    if (!extra) return;
    if (!chosen.includes(extra)) toggle(extra, true);
    setExtra("");
  };
  const why = (c: string) => {
    const r = reasons.get(c);
    const parts = [r?.own ? t.currencyOwn : null, r?.people.length ? t.currencyHome(r.people.join(", ")) : null, noRate(c) ? t.currencyNoRate : null].filter(Boolean);
    return parts.join(" · ");
  };
  return (
    <div className="grid gap-5">
      <p className="text-copy text-ink-2">{t.moneyLede}</p>
      <Field label={t.currency} help={t.currencyHelp} error={e("currency")} htmlFor={`${id}-cur`}>
        <select
          id={`${id}-cur`}
          className="field"
          value={own}
          onChange={(x) => setS((p) => ({ ...p, currency: x.target.value, currencyTouched: true }))}
          aria-invalid={Boolean(e("currency"))}
          aria-describedby={describedBy(`${id}-cur`, true, Boolean(e("currency")))}
        >
          {!own && <option value="">{t.currencyChoose}</option>}
          {currencies(own).map((c) => (
            <option key={c} value={c}>
              {c} · {currencyName(c, locale)}
            </option>
          ))}
        </select>
      </Field>
      {own && rateCodes && !rateCodes.includes(own) && (
        <p className="rounded-xl bg-highlight-soft px-3.5 py-2.5 text-sm text-ink-2" data-testid="own-no-rate">
          {t.ownNoRate(own)}
        </p>
      )}
      <fieldset className="grid gap-2">
        <legend className="label">{t.currenciesLegend}</legend>
        <p className="text-meta text-ink-3">{t.currenciesHelp}</p>
        <div className="grid gap-2 sm:grid-cols-2">
          {shown.map((c) => (
            <label key={c} className="choice">
              <input type="checkbox" checked={chosen.includes(c)} disabled={c === own} onChange={(x) => toggle(c, x.target.checked)} />
              <span className="min-w-0">
                <span className="block font-semibold [overflow-wrap:anywhere]">
                  {c} · {currencyName(c, locale)}
                </span>
                {why(c) && <span className="block text-meta text-ink-3">{why(c)}</span>}
              </span>
            </label>
          ))}
        </div>
        <div className="mt-1 grid gap-1">
          <label className="label" htmlFor={`${id}-add`}>
            {t.currencyAnother} <span className="font-normal text-ink-3">({t.optional})</span>
          </label>
          <div className="flex gap-2">
            <select id={`${id}-add`} className="field min-w-0 flex-1" value={extra} onChange={(x) => setExtra(x.target.value)}>
              <option value="">{t.currencyChoose}</option>
              {currencies()
                .filter((c) => !shown.includes(c))
                .map((c) => (
                  <option key={c} value={c}>
                    {c} · {currencyName(c, locale)}
                  </option>
                ))}
            </select>
            <button type="button" className="btn btn-secondary" disabled={!extra || chosen.length >= MAX_TRIP_CURRENCIES} onClick={addExtra}>
              <Plus size={16} aria-hidden /> {t.currencyAdd}
            </button>
          </div>
        </div>
        {e("currencies") && (
          <p role="alert" className="text-sm problem">
            {e("currencies")}
          </p>
        )}
      </fieldset>
    </div>
  );
}

function WhoStep({ s, set, setS, errors }: StepProps & { setS: React.Dispatch<React.SetStateAction<FormState>> }) {
  const t = newTripText();
  const roles = text().roles;
  const id = useId();
  const e = (k: string) => say(errors[k]);
  const update = (i: number, patch: Partial<FormState["people"][number]>) => setS((x) => ({ ...x, people: x.people.map((p, j) => (j === i ? { ...p, ...patch } : p)) }));
  return (
    <div className="grid gap-5">
      <p className="text-copy text-ink-2">{t.whoLede}</p>
      {/* The creator first, named as themself: their passport, with why it is asked as the field's help (P-F17). */}
      <section className="card grid gap-3 p-4" aria-labelledby={`${id}-me`}>
        <h3 id={`${id}-me`} className="text-copy font-semibold text-ink">
          {t.reviewYou}
        </h3>
        <NationalityField id={`${id}-natme`} label={profileText().yourPassport} help={`${profileText().passportsLede} ${profileText().nationalityHelp}`} value={s.ownerNationalities} onChange={(v) => set("ownerNationalities", v)} error={e("ownerNationalities")} text={profileText()} locale={portalLocale()} />
      </section>
      {s.people.length === 0 && <p className="text-meta text-ink-3">{t.noPeople}</p>}
      {s.people.map((p, i) => (
        // The list has no stable id of its own and a person is only ever added at the end or removed, so the position is the key.
        // biome-ignore lint/suspicious/noArrayIndexKey: see above
        <fieldset key={i} className="card grid gap-3 p-4">
          <legend className="label px-1">{t.personN(i + 1)}</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t.personName} error={e(`people.${i}.name`)} htmlFor={`${id}-n${i}`}>
              <input id={`${id}-n${i}`} className="field" value={p.name} maxLength={60} autoComplete="off" onChange={(x) => update(i, { name: x.target.value })} aria-invalid={Boolean(e(`people.${i}.name`))} aria-describedby={describedBy(`${id}-n${i}`, false, Boolean(e(`people.${i}.name`)))} />
            </Field>
            <Field label={t.personEmail} error={e(`people.${i}.email`)} htmlFor={`${id}-e${i}`}>
              <input id={`${id}-e${i}`} className="field" type="email" value={p.email} inputMode="email" autoComplete="off" onChange={(x) => update(i, { email: x.target.value })} aria-invalid={Boolean(e(`people.${i}.email`))} aria-describedby={describedBy(`${id}-e${i}`, false, Boolean(e(`people.${i}.email`)))} />
            </Field>
          </div>
          <NationalityField id={`${id}-nat${i}`} label={profileText().nationality} help={profileText().nationalityHelp} value={p.nationalities} onChange={(v) => update(i, { nationalities: v })} error={e(`people.${i}.nationalities`)} text={profileText()} locale={portalLocale()} />
          <div className="flex flex-wrap items-end justify-between gap-3">
            <Field label={t.personRole} error={e(`people.${i}.role`)} htmlFor={`${id}-r${i}`}>
              <select id={`${id}-r${i}`} className="field" value={p.role} onChange={(x) => update(i, { role: x.target.value as typeof p.role })}>
                {SETUP_ROLES.map((r) => (
                  <option key={r} value={r}>
                    {roles[r]}
                  </option>
                ))}
              </select>
            </Field>
            <button type="button" className="btn btn-ghost btn-sm" aria-label={t.removePerson(i + 1)} onClick={() => setS((x) => ({ ...x, people: x.people.filter((_, j) => j !== i) }))}>
              <X size={16} aria-hidden /> {t.removePerson(i + 1)}
            </button>
          </div>
        </fieldset>
      ))}
      {s.people.length > 0 && <p className="text-meta text-ink-3">{t.roleHelp}</p>}
      {e("people") && (
        <p role="alert" className="text-sm problem">
          {e("people")}
        </p>
      )}
      <div>
        <button type="button" className="btn btn-secondary" disabled={s.people.length >= 20} onClick={() => setS((x) => ({ ...x, people: [...x.people, { name: "", email: "", role: "traveler", nationalities: [] }] }))}>
          <Plus size={16} aria-hidden /> {t.addPerson}
        </button>
      </div>
      {/* About the people, so asked here (issue 73): it turns the trip's unavailable hours on. Off unless someone needs it. */}
      <fieldset className="grid gap-2" aria-describedby={`${id}-hours-help`}>
        <legend className="label">{t.hoursQuestion}</legend>
        <p id={`${id}-hours-help`} className="text-meta text-ink-3">
          {t.hoursHelp}
        </p>
        <div className="grid gap-2 sm:grid-cols-2">
          {([true, false] as const).map((on) => (
            <label key={String(on)} className="choice">
              <input type="radio" name={`${id}-hours`} checked={s.unavailableHours === on} onChange={() => set("unavailableHours", on)} />
              <span className="font-semibold">{on ? t.hoursYes : t.hoursNo}</span>
            </label>
          ))}
        </div>
      </fieldset>
    </div>
  );
}

function ResourcesStep({ s, set, errors, files, setFiles, byHand }: StepProps & { byHand?: boolean; files: File[]; setFiles: React.Dispatch<React.SetStateAction<File[]>> }) {
  const p = profileText(byHand);
  const r = p.resources;
  const e = (k: string) => say(errors[k]);
  return (
    <div className="grid gap-5">
      <p className="text-copy text-ink-2">{r.lede}</p>
      <LinkAdder text={p} onAdd={(l) => (s.links.some((x) => x.url === l.url) || s.links.length >= 20 ? undefined : set("links", [...s.links, l]))} disabled={s.links.length >= 20} />
      {s.links.length > 0 && (
        <ul className="grid gap-2" aria-label={r.links}>
          {s.links.map((l, i) => (
            <li key={l.url} className="card flex items-start gap-3 p-3">
              <div className="min-w-0 flex-1">
                <div className="font-semibold [overflow-wrap:anywhere]">{l.url}</div>
                {l.note && <div className="text-meta text-ink-2 [overflow-wrap:anywhere]">{l.note}</div>}
                {e(`resources.${i}.url`) && (
                  <p role="alert" className="text-sm problem">
                    {e(`resources.${i}.url`)}
                  </p>
                )}
              </div>
              <button type="button" className="btn btn-ghost btn-sm" aria-label={r.remove(l.url)} title={r.remove(l.url)} {...iconOnly("remove")} onClick={() => set("links", s.links.filter((x) => x.url !== l.url))}>
                <X size={16} aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
      <FilePicker text={p} onPick={(picked) => setFiles((x) => [...x, ...picked.filter((f) => !x.some((y) => y.name === f.name && y.size === f.size))])} />
      {files.length > 0 && (
        <ul className="flex flex-wrap gap-2" aria-label={r.files}>
          {files.map((f) => (
            <li key={`${f.name}-${f.size}`} className="chip">
              <span className="[overflow-wrap:anywhere]">{f.name}</span>
              <button type="button" className="ml-1 inline-flex items-center" aria-label={r.remove(f.name)} title={r.remove(f.name)} {...iconOnly("remove")} onClick={() => setFiles((x) => x.filter((y) => y !== f))}>
                <X size={14} aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

type Checked = { label: string; result: AddressCheck | "checking" | "unknown" };

function AddressStep({ s, set, parent, errors, onReady, onNext }: StepProps & { parent: string | null; onReady: (ready: boolean) => void; onNext: () => void }) {
  const t = newTripText();
  const id = useId();
  const { label, problem } = addressState(s.address);
  const [checked, setChecked] = useState<Checked | null>(null);
  const [wait, setWait] = useState(false);

  // "Is it free?", a moment after typing stops. A late answer for an address that has since changed is dropped.
  useEffect(() => {
    if (!parent || problem || !label) {
      setChecked(null);
      setWait(false);
      return;
    }
    setWait(true);
    let live = true;
    const timer = setTimeout(() => {
      portalApi.addressCheck(label).then(
        (r) => live && (setChecked({ label, result: r }), setWait(false)),
        () => live && (setChecked({ label, result: "unknown" }), setWait(false)),
      );
    }, 350);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [label, problem, parent]);

  const current = checked && checked.label === label ? checked.result : null;
  const status = current === "checking" || current === null ? null : current === "unknown" ? "unknown" : current.status;
  const typed = s.address.length > 0;
  const fieldError = errors.address ? say(errors.address) : problem && typed ? t.addressProblems[problem] : status === "taken" ? t.addressTaken : status === "reserved" ? t.addressReserved : undefined;
  const free = status === "free";
  const usable = !problem && typed && status !== "taken" && status !== "reserved";
  const ready = Boolean(parent) && usable && !wait && status !== null;
  // The form's own Next, in the footer where it is on every step, waits for this (P-F16).
  useEffect(() => onReady(ready), [ready, onReady]);

  if (!parent)
    return (
      <p role="alert" className="text-sm problem">
        {t.noDomain}
      </p>
    );
  return (
    <div className="grid gap-4">
      <p className="text-copy text-ink-2">{t.addressLede}</p>
      <Field label={t.address} help={t.addressHelp} error={fieldError} htmlFor={`${id}-addr`}>
        <div className="flex items-center gap-2">
          <input
            id={`${id}-addr`}
            className="field min-w-0 flex-1"
            value={s.address}
            maxLength={60}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            autoComplete="off"
            inputMode="url"
            onKeyDown={(x) => {
              if (x.key !== "Enter") return;
              x.preventDefault();
              if (ready) onNext();
            }}
            onChange={(x) => {
              set("addressTouched", true);
              set("address", x.target.value);
            }}
            aria-invalid={Boolean(fieldError)}
            aria-describedby={`${describedBy(`${id}-addr`, true, Boolean(fieldError))} ${id}-status`}
          />
          <span className="shrink-0 text-sm text-ink-3">.{parent}</span>
        </div>
      </Field>
      <p id={`${id}-status`} role="status" className={`text-sm ${free ? "font-medium text-positive" : "text-ink-3"}`}>
        {!usable
          ? ""
          : wait || status === null
            ? t.addressChecking
            : free
              ? `${t.addressFree} ${t.addressWill(`${label}.${parent}`)}`
              : status === "unknown"
                ? t.addressUnknown
                : ""}
      </p>
    </div>
  );
}

/** A line of the review: a plain line, or an answer with the question it answers ("Budget: Comfortable", P-F19). Empty answers are left out. */
type Line = string | readonly [label: string, value: string | null | undefined | false];
type Row = { step: StepKey; title: string; lines: Line[]; lead?: string };

const kept = (lines: Line[]): Line[] => lines.filter((l) => (typeof l === "string" ? l : l[1]));

/** The profile steps on the review: each answer named, or "Not set". */
function profileRows(s: FormState): Row[] {
  const p = profileText();
  const r = p.review;
  const shownProfile = visibleProfile(s);
  const e = shownProfile.essentials;
  const st = shownProfile.style;
  const c = shownProfile.constraints;
  const pick = (words: Record<string, string>, v: string | null) => (v ? words[v] : null);
  const list = (v: readonly string[]) => v.join(", ");
  return [
    {
      step: "essentials",
      title: p.sections.essentials,
      lines: [
        [r.region, e.region],
        e.lengthDays ? r.days(e.lengthDays) : "",
        [r.budget, pick(p.budgets, e.budget)],
        [r.leaving, list(e.departureCities)],
        [r.bigChange, s.profile.bigChange ? `${s.profile.bigChange.amount} ${s.profile.bigChange.currency}` : null],
      ],
    },
    { step: "interests", title: p.sections.interests, lines: [[r.interests, list(s.profile.interests.top.map((k) => p.interests[k]))], [r.extra, s.profile.interests.extra]] },
    {
      step: "style",
      title: p.sections.style,
      lines: [
        [r.pace, pick(p.paces, st.pace)?.split(":")[0]],
        [r.bases, pick(p.basesOptions, st.bases)],
        [r.lodging, pick(p.lodgings, st.lodging)],
        [r.gettingAround, pick(p.gettingAroundOptions, st.gettingAround)],
        [r.driving, pick(p.drivings, e.driving)],
        [r.rooms, pick(p.roomsOptions, st.rooms)],
      ],
    },
    { step: "constraints", title: p.sections.constraints, lines: [[r.mobility, pick(p.mobilities, c.mobility)], [r.food, list(c.food)], [r.mustDos, list(c.mustDos)], [r.hardNos, list(c.hardNos)]] },
  ];
}

function Review({ s, assistantChoice, looks, parent, onEdit, filesNames }: { s: FormState; assistantChoice: boolean; looks: GalleryLook[]; parent: string | null; onEdit: (k: StepKey) => void; filesNames: string[] }) {
  const t = newTripText();
  const p = profileText();
  const roles = text().roles;
  const locale = portalLocale();
  const base = s.theme ? (looks.find((l) => l.id === s.theme)?.name ?? s.theme) : t.lookDefault;
  const look = s.customTheme ? t.lookAdjusted(base) : base;
  const when = s.whenKind === "dates" ? (formatDateRange(s.start, s.end) ?? `${s.start} – ${s.end}`) : t.reviewUnsure(formatDateRange(s.windowStart, s.windowStart) ?? s.windowStart, formatDateRange(s.windowEnd, s.windowEnd) ?? s.windowEnd);
  const [own, ...others] = tripCurrencyList(s, locale);
  const countries = (list: readonly string[]) => list.map((n) => countryName(n, locale)).join(", ");
  const rows: Row[] = [
    {
      step: "trip",
      title: t.reviewTrip,
      lead: s.name,
      lines: [[t.reviewWhere, [s.country, ...s.places].join(", ")], [t.reviewShortName, s.shortName.trim()], [t.reviewLanguages, s.languages.map(nativeName).join(", ")], [t.reviewAssistant, assistantChoice && (s.assistantOff ? t.assistantNo : t.assistantYes(ASSISTANT_DISPLAY_NAME))]],
    },
    { step: "when", title: t.reviewWhen, lines: [when, [t.reviewTimeZone, s.timeZone.replaceAll("_", " ")]] },
    {
      step: "who",
      title: t.reviewWho,
      lines: [
        [t.reviewYou, countries(s.ownerNationalities) || p.nationalityNone],
        ...s.people.map((x): Line => [`${x.name} · ${roles[x.role]}`, countries(x.nationalities) || p.nationalityNone]),
        s.people.length === 0 ? t.reviewPeople(0) : "",
        [t.reviewHours, s.unavailableHours ? t.hoursYes : t.hoursNo],
      ],
    },
    { step: "address", title: t.reviewAddress, lines: [`${s.address}.${parent ?? ""}`] },
    { step: "money", title: t.steps.money, lines: [[t.reviewOwnCurrency, own ? `${own} · ${currencyName(own, locale)}` : null], [t.reviewOtherCurrencies, others.join(", ")]] },
    ...profileRows(s),
    { step: "resources", title: p.resources.title, lines: [[t.reviewLinks, s.links.map((l) => l.url).join(", ")], [t.reviewFiles, filesNames.join(", ")]] },
    { step: "look", title: t.reviewLook, lines: [look] },
  ];
  return (
    <div className="grid gap-4">
      <p className="text-copy text-ink-2">{t.reviewLede}</p>
      <dl className="grid gap-3">
        {rows.map((r) => {
          const lines = kept(r.lines);
          return (
            <div key={r.step} className="card flex flex-wrap items-start justify-between gap-3 p-4">
              <div className="min-w-0 flex-1">
                <dt className="text-meta font-semibold text-ink-3">{r.title}</dt>
                <dd className="mt-0.5 grid gap-0.5 text-copy text-ink [overflow-wrap:anywhere]">
                  {r.lead && <span className="font-semibold">{r.lead}</span>}
                  {lines.length === 0 && !r.lead && <span className="text-ink-3">{p.notSet}</span>}
                  {lines.map((l) =>
                    typeof l === "string" ? (
                      <span key={l}>{l}</span>
                    ) : (
                      <span key={l[0]}>
                        <span className="text-ink-3">{l[0]}: </span>
                        {l[1]}
                      </span>
                    ),
                  )}
                </dd>
              </div>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => onEdit(r.step)} aria-label={`${t.change}: ${r.title}`}>
                {t.change}
              </button>
            </div>
          );
        })}
      </dl>
    </div>
  );
}
