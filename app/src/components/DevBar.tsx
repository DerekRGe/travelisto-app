/**
 * The local preview's bar (roadmap O.2, O.3): a bar across the top of every page, in the place and style of the family preview's bar. Closed, it is
 * one line that says what is chosen (the day, the device, the account, the theme and any accessibility preview); opened, it holds the controls,
 * and a switch between the made-up trips the preview seeded (roadmap O.16f). It
 * stays at the top while the page scrolls, and everything that sticks below it adds its height (`--dev-bar-h`, set here).
 *
 * Drawn only when the Worker said, at start, that this is a developer's own machine (src/lib/dev-tools.ts); a deployed app draws nothing and
 * has no route behind it. A chosen device shows the app in a same-origin frame of exactly that size; the bar is drawn by the page above
 * only, never inside the frame. The accessibility previews (text size, reduced motion, colour vision) are lib/dev-prefs.ts.
 */
import clsx from "clsx";
import { Check, ChevronDown, ChevronUp, RotateCw, Wrench } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { t } from "@/i18n";
import { chooseDevice, deviceById, frameSize, inPreviewFrame, sizeText, useDeviceChoice, DEVICES, type DeviceChoice } from "@/lib/dev-devices";
import { activePrefs, devPrefs, onDevPrefs, setDevPrefs, startDevPrefs, TEXT_SIZES, VISIONS, type DevPrefs, type Vision } from "@/lib/dev-prefs";
import { chooseAccount, chooseDay, devState, onDevState, onFrameReload, tripHandoff, type DevAccount, type DevState } from "@/lib/dev-tools";
import { fmtDate } from "@/lib/dates";
import { devPhaseDays } from "@/lib/dev-days";
import { phaseFor, type PhaseMode } from "@/lib/phase";
import { useTheme, type ThemeMode } from "@/lib/theme";
import { tripSettings } from "@/shared/trip-settings";

const MODES: PhaseMode[] = ["planning", "final-week", "trip", "after"];
const THEMES: ThemeMode[] = ["system", "light", "dark"];
const FIELD = "h-9 min-w-0 rounded-lg border border-line bg-card px-2 text-sm text-ink";

const useDevState = () => useSyncExternalStore(onDevState, devState, () => null);
const useDevPrefs = () => useSyncExternalStore(onDevPrefs, devPrefs, devPrefs);

/** The access an account has, in the app's own role words (People page) plus the platform grant. */
const accountWords = (a: DevAccount) => [a.role ? t.members.roles[a.role] : t.dev.notMember, ...(a.admin ? [t.dev.admin] : [])].join(" · ");

/** The day chosen, as one phrase: "Real day", or the phase and the date. */
const dayText = (chosen: string | null) => (chosen === null ? t.dev.phase.real : t.dev.chosenDayText(t.dev.phase[phaseFor(chosen).mode], fmtDate(chosen, true)));

/**
 * Around the app: the bar above it, and, when a device is chosen, the app in a frame of that size in its place.
 * Inside a frame, and on a deployed app, it is the app and nothing else (the framed app still applies the accessibility previews).
 */
export function DevFrameHost({ children }: { children: ReactNode }) {
  const dev = useDevState();
  const choice = useDeviceChoice();
  const on = !!dev;
  useEffect(() => (on ? startDevPrefs() : undefined), [on]);
  if (!dev || inPreviewFrame()) return <>{children}</>;
  const device = choice ? deviceById(choice.id) : undefined;
  return (
    <>
      <DevBar dev={dev} choice={choice} />
      {device && choice ? <Stage name={device.name} size={frameSize(device, choice.landscape)} /> : children}
    </>
  );
}

function DevBar({ dev, choice }: { dev: DevState; choice: DeviceChoice | null }) {
  const [open, setOpen] = useState(false);
  const bar = useRef<HTMLElement>(null);
  const { mode } = useTheme();
  const prefs = useDevPrefs();
  const device = choice ? deviceById(choice.id) : undefined;
  const me = dev.accounts.find((a) => a.email === dev.as);
  const deviceText = device && choice ? `${device.name} ${sizeText(frameSize(device, choice.landscape))}` : t.dev.thisWindow;
  const account = me ? `${me.name} (${accountWords(me)})` : "–";
  const extras = activePrefs(prefs, { text: t.dev.textSummary, motion: t.dev.motionOn, vision: t.dev.vision });
  const line = t.dev.summary(dayText(dev.today), deviceText, account, t.dev.theme[mode], extras);
  // The text-size preview scales this page's root font size; the bar steps back by the same factor so it stays the size of a tool, not of the app.
  const zoom = !choice && prefs.text !== 100 ? 100 / prefs.text : undefined;

  // Everything that sticks to the top of the page sits below this bar: it publishes its height.
  // biome-ignore lint/correctness/useExhaustiveDependencies: measured again when the text-size step-back changes
  useEffect(() => {
    const el = bar.current;
    if (!el) return;
    const root = document.documentElement;
    const publish = () => root.style.setProperty("--dev-bar-h", `${Math.round(el.getBoundingClientRect().height)}px`);
    publish();
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(publish);
    ro?.observe(el);
    return () => {
      ro?.disconnect();
      root.style.removeProperty("--dev-bar-h");
    };
  }, [zoom]);

  return (
    <section ref={bar} aria-label={t.dev.title} data-testid="dev-bar" style={{ zoom }} className="sticky top-0 z-40 border-b border-line-strong bg-sunken text-sm font-medium text-ink">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex min-h-10 w-full items-center gap-2 px-3 py-1.5 text-left">
        <Wrench size={14} className="shrink-0 text-ink-3" aria-hidden />
        <span className="min-w-0 flex-1 truncate">{line}</span>
        <span className="flex shrink-0 items-center gap-1 text-xs font-semibold text-ink-2">
          <span className="hidden sm:inline">{open ? t.dev.closeBar : t.dev.change}</span>
          {open ? <ChevronUp size={16} aria-hidden /> : <ChevronDown size={16} aria-hidden />}
        </span>
      </button>
      {open && <Controls dev={dev} choice={choice} prefs={prefs} />}
    </section>
  );
}

/** One choice of a group: the chosen one is filled with the accent and carries a check; the others are bordered and quiet. */
function Choice({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={on} className={clsx("btn btn-sm", on ? "btn-primary" : "btn-secondary")}>
      {on && <Check size={14} strokeWidth={2.5} aria-hidden />}
      {children}
    </button>
  );
}

function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="grid gap-1">
      <span className="text-xs font-semibold text-ink-2">{label}</span>
      <div className="flex flex-wrap items-center gap-1.5">{children}</div>
    </div>
  );
}

function Controls({ dev, choice, prefs }: { dev: DevState; choice: DeviceChoice | null; prefs: DevPrefs }) {
  const chosen = dev.today;
  const days = devPhaseDays(tripSettings().dates);
  const { mode, setMode } = useTheme();
  const [failed, setFailed] = useState(false);
  const [accountFailed, setAccountFailed] = useState(false);
  const use = async (date: string | null) => setFailed(!(await chooseDay(date)));
  const modeOf = chosen === null ? null : phaseFor(chosen).mode;
  return (
    <div className="flex max-h-[70dvh] flex-wrap items-start gap-x-6 gap-y-3 overflow-y-auto border-t border-line px-3 pt-2 pb-3 font-normal">
      <Group label={t.dev.dayLabel}>
        <Choice on={chosen === null} onClick={() => void use(null)}>
          {t.dev.phase.real}
        </Choice>
        {MODES.map((m) => (
          <Choice key={m} on={modeOf === m} onClick={() => void use(days[m])}>
            {t.dev.phase[m]}
          </Choice>
        ))}
        <input type="date" aria-label={t.dev.chosenDay} value={chosen ?? ""} onChange={(e) => e.target.value && void use(e.target.value)} className={clsx(FIELD, "w-[9.5rem]")} />
        {failed && <span role="alert" className="text-xs text-ink-2">{t.dev.dayFailed}</span>}
      </Group>
      <label className="grid gap-1 text-xs font-semibold text-ink-2">
        {t.dev.deviceLabel}
        <span className="flex gap-1.5">
          <select
            value={choice?.id ?? ""}
            onChange={(e) => chooseDevice(e.target.value ? { id: e.target.value, landscape: choice?.landscape ?? false } : null)}
            className={clsx(FIELD, "w-auto max-w-[16rem] font-normal")}
          >
            <option value="">{t.dev.thisWindow}</option>
            {DEVICES.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name} {sizeText(d)}
              </option>
            ))}
          </select>
          {choice && (
            <button
              type="button"
              onClick={() => chooseDevice({ ...choice, landscape: !choice.landscape })}
              aria-pressed={choice.landscape}
              title={`${t.dev.rotate}: ${choice.landscape ? t.dev.landscape : t.dev.portrait}`}
              className={clsx("btn btn-sm", choice.landscape ? "btn-primary" : "btn-secondary")}
            >
              <RotateCw size={14} aria-hidden />
              <span>{t.dev.rotate}</span>
            </button>
          )}
        </span>
      </label>
      {(dev.trips?.length ?? 0) > 1 && (
        <label className="grid gap-1 text-xs font-semibold text-ink-2">
          {t.dev.tripLabel}
          <select
            value={dev.trips?.find((x) => x.here)?.host ?? ""}
            onChange={(e) => e.target.value && location.assign(tripHandoff(e.target.value, dev))}
            className={clsx(FIELD, "w-auto max-w-[18rem] font-normal")}
          >
            {!dev.trips?.some((x) => x.here) && <option value="" />}
            {dev.trips?.map((x) => (
              <option key={x.host} value={x.host}>
                {x.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="grid gap-1 text-xs font-semibold text-ink-2">
        {t.dev.accountLabel}
        <select value={dev.as ?? ""} onChange={async (e) => setAccountFailed(!(await chooseAccount(e.target.value)))} className={clsx(FIELD, "w-auto max-w-[18rem] font-normal")}>
          {dev.as === null && <option value="" />}
          {dev.accounts.map((a) => (
            <option key={a.email} value={a.email}>
              {a.name} ({accountWords(a)})
            </option>
          ))}
        </select>
        {accountFailed && <span role="alert" className="font-normal">{t.dev.accountFailed}</span>}
      </label>
      <Group label={t.dev.themeLabel}>
        {THEMES.map((m) => (
          <Choice key={m} on={mode === m} onClick={() => setMode(m)}>
            {t.dev.theme[m]}
          </Choice>
        ))}
      </Group>
      <Group label={t.dev.textLabel}>
        {TEXT_SIZES.map((n) => (
          <Choice key={n} on={prefs.text === n} onClick={() => setDevPrefs({ text: n })}>
            {t.dev.textPct(n)}
          </Choice>
        ))}
      </Group>
      <Group label={t.dev.motionLabel}>
        <Choice on={prefs.motion} onClick={() => setDevPrefs({ motion: !prefs.motion })}>
          {t.dev.motionOn}
        </Choice>
      </Group>
      <label className="grid gap-1 text-xs font-semibold text-ink-2">
        {t.dev.visionLabel}
        <select value={prefs.vision} onChange={(e) => setDevPrefs({ vision: e.target.value as Vision })} className={clsx(FIELD, "w-auto max-w-[12rem] font-normal")}>
          {VISIONS.map((v) => (
            <option key={v} value={v}>
              {t.dev.vision[v]}
            </option>
          ))}
        </select>
      </label>
      <p className="basis-full text-xs text-ink-3">{t.dev.hint}</p>
    </div>
  );
}

/** The app in a frame of exactly the device's size, centred on a neutral ground, with the device's name and size under it. */
function Stage({ name, size }: { name: string; size: { width: number; height: number } }) {
  const frame = useRef<HTMLIFrameElement>(null);
  // The frame starts on the page the developer is on; after that, its own navigation is its own.
  const [src] = useState(() => `${location.pathname}${location.search}${location.hash}`);
  useEffect(
    () =>
      onFrameReload(() => {
        try {
          frame.current?.contentWindow?.location.reload();
        } catch {
          // gone or cross-origin: nothing to reload
        }
      }),
    [],
  );
  return (
    <div className="flex min-h-[calc(100dvh-var(--dev-bar-h,0px))] flex-col items-center overflow-x-auto bg-line/40 px-3 py-5">
      <iframe
        ref={frame}
        src={src}
        title={t.dev.frameTitle(name)}
        style={{ width: size.width, height: size.height }}
        className="block shrink-0 border border-line-strong bg-paper shadow-float"
      />
      <p className="mt-3 text-sm text-ink-2" data-testid="dev-frame-caption">
        {t.dev.frameCaption(name, sizeText(size))}
      </p>
    </div>
  );
}
