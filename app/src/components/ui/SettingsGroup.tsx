import clsx from "clsx";
import { type ComponentProps, type ReactNode, useId } from "react";

/**
 * Settings are grouped into panels: a small title, a card of rows split by hairlines, and one quiet note under it
 * that covers the whole group (so a row never carries its own paragraph). Sits on the paper background.
 *   <SettingsGroup title="Notifications" footer="Quiet from 22:00 to 07:00.">
 *     <SettingsRow label="Notify me"><Switch … /></SettingsRow>
 *   </SettingsGroup>
 */
export function SettingsGroup({ title, label, footer, children }: { title?: string; /** Its name for a screen reader when no title is drawn (the page's heading already says it). */ label?: string; footer?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={title ? id : undefined} aria-label={title ? undefined : label}>
      {title && (
        <h3 id={id} className="mb-2 px-1.5 text-meta font-semibold text-ink-2">
          {title}
        </h3>
      )}
      <div className="divide-y divide-line overflow-hidden rounded-2xl border border-(--card-edge) bg-card">{children}</div>
      {/* Help a person needs is read at 13px in the second ink, never the caption size (roadmap D.16, F10). */}
      {footer && <div className="mt-2 px-1.5 text-meta text-ink-2">{footer}</div>}
    </section>
  );
}

/** The line under a row's name: 13px in the second ink, so it reads at arm's length. */
export const SETTINGS_HINT = "mt-0.5 block text-meta text-ink-2";

const ROW = "flex min-h-14 items-center justify-between gap-x-3 gap-y-1 px-3.5 py-2 text-sm";

/** A row that is a link (a page of its own, another site): give it to a <Link> or <a>, with a chevron or arrow at its end. */
export const SETTINGS_LINK_ROW = clsx(ROW, "press w-full gap-3 text-left transition-colors duration-(--motion-fast) hover:bg-sunken");

/** One setting: its name on the left, its control on the right. The control drops to its own line when both can't fit. */
export function SettingsRow({ label, hint, children }: { label: string; /** One line about what the choice does, under its name. */ hint?: string; children: ReactNode }) {
  return (
    <div className={clsx(ROW, "flex-wrap")}>
      <span className="min-w-0">
        <span className="block font-medium text-ink">{label}</span>
        {hint && <span className={SETTINGS_HINT}>{hint}</span>}
      </span>
      <span className="ml-auto flex min-w-0 items-center">{children}</span>
    </div>
  );
}

/** A row that is itself a button: opens something, or does one thing ("Send a test", "Sign out"). */
export function SettingsAction({ className, children, ...rest }: ComponentProps<"button">) {
  return (
    <button type="button" className={clsx(ROW, "press w-full text-left font-medium text-ink transition-colors duration-(--motion-fast) hover:bg-sunken", className)} {...rest}>
      {children}
    </button>
  );
}

/** An on/off setting whose whole row is the tap target. `sub` marks a row inside an opened list. */
export function SwitchRow({ label, hint, checked, disabled, sub, onChange }: { label: string; hint?: string; checked: boolean; disabled?: boolean; sub?: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className={clsx(ROW, "cursor-pointer", sub && "min-h-12 bg-paper/50")}>
      <span className="min-w-0">
        <span className={clsx("block text-ink", !sub && "font-medium")}>{label}</span>
        {hint && <span className={SETTINGS_HINT}>{hint}</span>}
      </span>
      <input type="checkbox" role="switch" className="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

/**
 * One of a few choices that each need a line of explanation (a radio group where Segmented's short labels won't do).
 * Give the rows of one choice the same `name`. `sub` marks a row inside an opened list (Group rules, like SwitchRow).
 *   <ChoiceRow name="rule" label="More yes than no" hint="…" checked={v === "majority"} onChange={() => set("majority")} />
 */
export function ChoiceRow({ name, label, hint, checked, disabled, sub, onChange }: { name: string; label: string; hint?: string; checked: boolean; disabled?: boolean; sub?: boolean; onChange: () => void }) {
  return (
    <label className={clsx(ROW, "cursor-pointer", sub && "min-h-12 bg-paper/50", disabled && "cursor-default opacity-60")}>
      <span className="min-w-0">
        <span className={clsx("block text-ink", (!sub || checked) && "font-medium")}>{label}</span>
        {hint && <span className={SETTINGS_HINT}>{hint}</span>}
      </span>
      <input type="radio" name={name} className="size-5 shrink-0" checked={checked} disabled={disabled} onChange={onChange} />
    </label>
  );
}
