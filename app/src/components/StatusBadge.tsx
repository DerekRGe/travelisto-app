import clsx from "clsx";
import { tripSettings } from "@/shared/trip-settings";
import { Check } from "lucide-react";
import type { ItemStatus } from "@/shared/schema";
import { t } from "@/i18n";
import { DAY_STATUS, STATUS } from "@/lib/items";

/**
 * Status indicator. Chosen / booked / confirmed render as a positive seal stamp
 * (印章) that always carries its label (in the app language); other statuses are quiet pills.
 *   <StatusBadge status="booked" />            // seal
 *   <StatusBadge status="shortlisted" />       // highlight pill
 *   <StatusBadge status="chosen" size="lg" />  // bigger seal for headers
 */
export function StatusBadge({ status, size = "md", className }: { status: ItemStatus; size?: "sm" | "md" | "lg"; className?: string }) {
  const m = STATUS[status];
  if (!m) return null;
  const label = m.label;
  if (m.seal) return <Seal zh={m.zh} label={label} filled={status !== "chosen"} double={status === "confirmed"} size={size} className={className} />;
  return <Pill label={label} tone={m.tone} soft={m.soft} size={size} className={className} />;
}

function Pill({ label, tone, soft, size, className }: { label: string; tone: string; soft: string; size?: "sm" | "md" | "lg"; className?: string }) {
  return (
    <span
      className={clsx("inline-flex items-center rounded-full text-xs font-medium whitespace-nowrap", size === "sm" ? "px-2 py-0.5" : "px-2.5 py-0.5", className)}
      style={{ color: tone, background: soft }}
    >
      {label}
    </span>
  );
}

/**
 * The seal; exported for custom uses (e.g. "3/3 approved" stamp). The English
 * label always shows. The Chinese stamp is a small accent at md/lg only; at sm
 * (and without `zh`) the seal is an English stamp: ✓ Chosen, Booked.
 */
export function Seal({
  zh,
  label,
  filled = true,
  double = false,
  size = "md",
  tone = "var(--positive)",
  className,
}: {
  zh?: string;
  label?: string;
  filled?: boolean;
  double?: boolean;
  size?: "sm" | "md" | "lg";
  tone?: string;
  className?: string;
}) {
  // A filled stamp carries on-accent text, so it needs the accent's fill role (darker in dark mode).
  const ink = filled ? tone.replace(/^var\(--(positive|highlight|accent)\)$/, "var(--$1-fill)") : tone;
  const stampStyle = {
    color: filled ? "var(--on-accent)" : tone,
    background: filled ? ink : "transparent",
    border: `1.5px solid ${ink}`,
    boxShadow: double ? `0 0 0 1.5px var(--card), 0 0 0 3px ${ink}` : undefined,
  };
  if (size === "sm" || !zh)
    return (
      <span
        className={clsx("seal inline-flex items-center gap-1 rounded-md font-semibold whitespace-nowrap", size === "lg" ? "h-8 px-2.5 text-sm" : "h-6 px-1.5 text-xs", className)}
        style={{ ["--seal-rot" as string]: "0deg", ...stampStyle }}
      >
        {!filled && <Check size={12} strokeWidth={3} aria-hidden />}
        {label}
      </span>
    );
  const dims = size === "lg" ? "h-9 px-2.5 text-copy" : "h-7 px-2 text-meta";
  return (
    <span className={clsx("inline-flex items-center gap-1.5 whitespace-nowrap", className)}>
      <span
        aria-hidden
        lang={tripSettings().localScript?.lang}
        className={clsx("zh seal inline-flex items-center rounded-md leading-none font-semibold tracking-[0.12em]", dims)}
        style={{ ["--seal-rot" as string]: "-4deg", transform: "rotate(-4deg)", ...stampStyle }}
      >
        {zh}
      </span>
      {label && (
        <span className="text-xs font-semibold tracking-wide" style={{ color: tone }}>
          {label}
        </span>
      )}
    </span>
  );
}

/** Day status (idea → planned → booked → confirmed). */
export function DayStatusBadge({ status }: { status: keyof typeof DAY_STATUS }) {
  const m = DAY_STATUS[status];
  const label = t.common.status[status] ?? status;
  if (status === "booked" || status === "confirmed") return <Seal label={label} size="sm" />;
  return <Pill label={label} tone={m.tone} soft={m.soft} size="sm" />;
}
