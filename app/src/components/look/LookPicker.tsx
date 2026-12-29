import clsx from "clsx";
import { ChevronDown } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { availableArt, checkLookName, editColour, EDIT_ROLES, normalSeal, setBackdrop, setFont, setHero, setSeal, type EditRole } from "@/shared/theme-edit";
import { BACKDROP_IDS, contrastFailures, FONT_IDS, HERO_IDS, type Mode, type Theme } from "@/shared/theme";
import { LookPreview } from "./LookPreview";
import { LookImageUpload } from "./LookImageUpload";
import type { LookText } from "./text";

/** A place to start: a gallery look, the plain default, or (in a trip) the trip's own look now. */
export interface LookStart {
  key: string;
  name: string;
  theme: Theme;
  /** Shown under the name: "Yours" or "Built in". */
  tag?: "mine" | "builtIn";
}

export type GallerySave = (name: string, theme: Theme) => Promise<{ ok: true; started: LookStart } | { ok: false; message: string }>;

/** The choices of a list with "own" first when the look has art of its own for it, and left out when it has none. */
const ownFirst = <T extends string>(ids: readonly T[], hasOwn: boolean): T[] => [...(hasOwn ? ids.filter((i) => i === "own") : []), ...ids.filter((i) => i !== "own")];

/** Is every pair of colours readable? A look that is not cannot be saved or used. */
export const isReadable = (theme: Theme) => contrastFailures(theme).length === 0;

type Level = 2 | 3;
/** A section's heading at the level the page needs (Look: h2 under the page's h1; the new-trip form: h3 under the step's h2). */
function Heading({ level, id, children }: { level: Level; id: string; children: React.ReactNode }) {
  const Tag = level === 2 ? "h2" : "h3";
  return (
    <Tag id={id} className={level === 2 ? "font-display text-xl font-medium text-ink" : "text-copy font-semibold text-ink"}>
      {children}
    </Tag>
  );
}

/**
 * The theme picker (roadmap 4.2), shared by the portal's new-trip form and the trip's own Look page: start from a look, adjust it, see
 * the whole thing in miniature in light and dark (LookPreview), and optionally save it to the shared gallery. Controlled: the parent
 * holds the candidate `theme` and which start it came from, and decides what saving means.
 *
 * The gallery comes first and is all most people need; the editor opens on request (roadmap D.13, P-F15, O-F14). While it is open the
 * preview stays in view beside the controls on a wide page, and above them, folded to the card and the buttons, everywhere else.
 *
 * Six colours are offered (the dark ones follow, src/shared/theme-edit.ts), two fonts and a backdrop from the allowed lists, a drawing and
 * the seal letters. Every change is checked with the shared contrast rules as it is made; a pair that does not read is named in
 * words, and the parent is told through `isReadable(theme)` so it can refuse to save.
 */
export function LookPicker({
  text,
  starts,
  theme,
  startKey,
  onChange,
  saveToGallery,
  level = 2,
  wide = false,
  stickyClassName = "top-0",
}: {
  text: LookText;
  starts: LookStart[];
  theme: Theme;
  startKey: string;
  onChange: (theme: Theme, startKey: string) => void;
  /** Left out when this account may not add to the shared gallery. */
  saveToGallery?: GallerySave;
  /** The level of the picker's section headings. */
  level?: Level;
  /** A page wide enough to put the preview beside the controls from laptop width (the Look page); else the preview sits above them. */
  wide?: boolean;
  /** Where the preview stops while the controls scroll under it: below the page's own sticky header, if it has one. */
  stickyClassName?: string;
}) {
  const id = useId();
  const [mode, setMode] = useState<Mode>("light");
  const [editing, setEditing] = useState(false);
  const [sealTyped, setSealTyped] = useState(theme.seal ?? "");
  const failures = useMemo(() => contrastFailures(theme), [theme]);
  const start = starts.find((s) => s.key === startKey);
  // Art the look started with stays on offer after a built-in one is chosen, until another start is chosen.
  const spare = start?.theme.art;
  const art = availableArt(theme, spare);
  const edit = (next: Theme) => onChange(next, startKey);
  const choose = (s: LookStart) => {
    setSealTyped(s.theme.seal ?? "");
    onChange(s.theme, s.key);
  };

  return (
    <div className="grid gap-6">
      {/* At most two cards across on a wide page, so each sample keeps its lines (O-F15, D.4). */}
      <section aria-labelledby={`${id}-start`} className={clsx("grid gap-3", wide && "max-w-3xl")}>
        <div className="grid gap-1">
          <Heading level={level} id={`${id}-start`}>
            {text.start}
          </Heading>
          <p className="text-meta text-ink-3">{text.startHelp}</p>
        </div>
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,19rem),1fr))] gap-2" role="radiogroup" aria-labelledby={`${id}-start`}>
          {starts.map((s) => (
            <label key={s.key} className={clsx("grid cursor-pointer gap-2 rounded-2xl border-2 p-2 has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ink", s.key === startKey ? "border-accent" : "border-line")}>
              <input type="radio" name={`${id}-start`} className="sr-only" checked={s.key === startKey} onChange={() => choose(s)} />
              <LookPreview theme={s.theme} mode={mode} text={text} compact />
              <span className="block px-1">
                <span className="block font-semibold [overflow-wrap:anywhere]">{s.name}</span>
                {s.tag && <span className="block text-meta text-ink-3">{s.tag === "mine" ? text.yours : text.builtIn}</span>}
              </span>
            </label>
          ))}
        </div>
        <div>
          <button type="button" className="btn btn-secondary" aria-expanded={editing} aria-controls={`${id}-editor`} onClick={() => setEditing((x) => !x)}>
            <ChevronDown size={16} aria-hidden className={clsx("transition-transform duration-(--motion-base)", editing && "rotate-180")} />
            {editing ? text.editDone : text.edit}
          </button>
        </div>
      </section>

      {editing && (
        <div id={`${id}-editor`} className={clsx("grid items-start gap-6", wide && "lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]")}>
          {/* The preview first in the reading order, and held in view while the controls below (or beside) it scroll. */}
          <section aria-labelledby={`${id}-preview`} className={clsx("sticky z-10 grid gap-2 bg-paper py-2", stickyClassName, wide && "lg:order-2")}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Heading level={level} id={`${id}-preview`}>
                {text.preview}
              </Heading>
              <div role="group" aria-label={text.mode} className="flex gap-1">
                {(["light", "dark"] as const).map((m) => (
                  <button key={m} type="button" aria-pressed={mode === m} className={clsx("chip press hit", mode === m ? "border-ink bg-ink text-paper" : "border-line-strong bg-card text-ink-2")} onClick={() => setMode(m)}>
                    {text.modes[m]}
                  </button>
                ))}
              </div>
            </div>
            <p className={clsx("text-meta text-ink-3", wide ? "max-lg:sr-only" : "sr-only")}>{text.previewHelp}</p>
            <LookPreview theme={theme} mode={mode} text={text} fold={wide ? "below-lg" : "always"} />
          </section>

          <div className={clsx("grid gap-6", wide && "lg:order-1")}>
            <section aria-labelledby={`${id}-colours`} className="grid gap-3">
              <div className="grid gap-1">
                <Heading level={level} id={`${id}-colours`}>
                  {text.colours}
                </Heading>
                <p className="text-meta text-ink-3">{text.coloursHelp}</p>
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                {EDIT_ROLES.map((r: EditRole) => (
                  // The swatch is the colour; its code is the picker's business, not the row's (O-F16).
                  <label key={r} className="card flex items-center gap-3 p-2.5">
                    <input
                      type="color"
                      data-role={r}
                      aria-label={text.colourOf(text.roles[r])}
                      value={theme.light[r]}
                      onChange={(e) => edit(editColour(theme, r, e.target.value))}
                      className="h-11 w-11 flex-none cursor-pointer rounded-lg border border-line-strong bg-transparent p-0.5"
                    />
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold">{text.roles[r]}</span>
                      <span className="block text-xs text-ink-3">{text.roleHelp[r]}</span>
                    </span>
                  </label>
                ))}
              </div>
              <ContrastReport text={text} failures={failures} />
            </section>

            <section aria-labelledby={`${id}-fonts`} className="grid gap-3">
              <Heading level={level} id={`${id}-fonts`}>
                {text.fonts}
              </Heading>
              <div className="grid gap-3 sm:grid-cols-2">
                <Pick label={text.headingFont} value={theme.headingFont} options={FONT_IDS.map((f) => [f, text.fontNames[f]])} onChange={(v) => edit(setFont(theme, "headingFont", v as never))} />
                <Pick label={text.bodyFont} value={theme.bodyFont} options={FONT_IDS.map((f) => [f, text.fontNames[f]])} onChange={(v) => edit(setFont(theme, "bodyFont", v as never))} />
              </div>
            </section>

            <section aria-labelledby={`${id}-details`} className="grid gap-3">
              <Heading level={level} id={`${id}-details`}>
                {text.details}
              </Heading>
              <div className="grid gap-3 sm:grid-cols-2">
                {/* The look's own backdrop and drawing (roadmap 5.17) are offered first, and only when the look or its start has them. */}
                <Pick label={text.backdrop} value={theme.backdrop} options={ownFirst(BACKDROP_IDS, !!art.backdrop).map((b) => [b, text.backdropNames[b]])} onChange={(v) => edit(setBackdrop(theme, v as never, spare))} />
                <Pick label={text.hero} value={theme.hero} options={ownFirst(HERO_IDS, !!art.hero).map((h) => [h, text.heroNames[h]])} onChange={(v) => edit(setHero(theme, v as never, spare))} />
                <label className="grid gap-1 sm:col-span-2">
                  <span className="label">{text.seal}</span>
                  <input
                    className="field max-w-40 uppercase"
                    value={sealTyped}
                    maxLength={3}
                    autoCapitalize="characters"
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(e) => {
                      const typed = normalSeal(e.target.value);
                      setSealTyped(typed);
                      edit(setSeal(theme, typed));
                    }}
                  />
                  <span className="text-meta text-ink-3">{text.sealHelp}</span>
                </label>
              </div>
            </section>

            {saveToGallery && <LookImageUpload theme={theme} onChange={edit} text={text} />}

            {start && (
              <div>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => choose(start)}>
                  {text.reset}
                </button>
              </div>
            )}

            {saveToGallery && <SaveToGallery text={text} level={level} theme={theme} readable={failures.length === 0} save={saveToGallery} onSaved={(s) => choose(s)} />}
          </div>
        </div>
      )}
    </div>
  );
}

function Pick({ label, value, options, onChange }: { label: string; value: string; options: (readonly [string, string])[]; onChange: (v: string) => void }) {
  return (
    <label className="grid gap-1">
      <span className="label">{label}</span>
      <select className="field" value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map(([v, name]) => (
          <option key={v} value={v}>
            {name}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Live contrast: what does not read, in words, or one line saying everything does. */
function ContrastReport({ text, failures }: { text: LookText; failures: ReturnType<typeof contrastFailures> }) {
  if (failures.length === 0)
    return (
      <p role="status" data-testid="contrast-ok" className="rounded-xl bg-positive-soft p-3 text-sm text-positive">
        {text.readsWell}
      </p>
    );
  return (
    <div role="alert" data-testid="contrast-failures" className="problem-box grid gap-2 p-3 text-sm">
      <p className="font-semibold text-ink">{text.tooHard}</p>
      <ul className="grid list-disc gap-1 pl-5 text-ink-2">
        {failures.map((f) => (
          <li key={`${f.mode}-${f.text}-${f.on}`}>{text.failLine(f.mode, text.pairs[`${f.text}/${f.on}`] ?? `${f.text}/${f.on}`, f.ratio.toFixed(1), f.min)}</li>
        ))}
      </ul>
      <p className="text-ink-3">{text.fixHint}</p>
    </div>
  );
}

function SaveToGallery({ text, level, theme, readable, save, onSaved }: { text: LookText; level: Level; theme: Theme; readable: boolean; save: GallerySave; onSaved: (s: LookStart) => void }) {
  const id = useId();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const checked = checkLookName(name);
  const submit = async () => {
    setDone(null);
    if (!checked.ok) return setProblem(text.nameErrors[checked.problem]);
    if (!readable) return setProblem(text.needsReadable);
    setProblem(null);
    setBusy(true);
    const r = await save(checked.name, theme);
    setBusy(false);
    if (!r.ok) return setProblem(r.message);
    setName("");
    setDone(text.galleryAdded(r.started.name));
    onSaved(r.started);
  };
  return (
    <section aria-labelledby={`${id}-gallery`} className="grid gap-2 border-t border-line pt-5">
      <Heading level={level} id={`${id}-gallery`}>
        {text.gallery}
      </Heading>
      <p className="text-meta text-ink-3">{text.galleryHelp}</p>
      <label className="grid gap-1">
        <span className="label">{text.galleryName}</span>
        <input className="field" value={name} maxLength={60} autoComplete="off" aria-invalid={problem !== null} onChange={(e) => setName(e.target.value)} />
        <span className="text-meta text-ink-3">{text.galleryNameHelp}</span>
      </label>
      {problem && (
        <p role="alert" className="text-sm problem">
          {problem}
        </p>
      )}
      {done && (
        <p role="status" className="text-sm text-positive">
          {done}
        </p>
      )}
      <div>
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void submit()}>
          {busy ? text.galleryAdding : text.galleryAdd}
        </button>
      </div>
    </section>
  );
}
