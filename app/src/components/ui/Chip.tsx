import clsx from "clsx";
import type { ButtonHTMLAttributes, ReactNode } from "react";

/** The chip's class string, for the rare chip that can't be a <Chip> (a link, a removable pill). */
export function chipClass(pressed: boolean, surface: "card" | "paper" = "card") {
  return clsx("chip press hit", pressed ? "border-ink bg-ink text-paper" : clsx(surface === "card" ? "border-line-strong bg-card" : "bg-paper", "text-ink-2 hover:border-ink-3"));
}

/**
 * A filter / toggle chip. `pressed` is the on state (aria-pressed; ink fill). `count` is the quiet number after
 * the label, `icon` a glyph before it. `surface` paper is for chips inside dialogs. Needs a handler, so never
 * render one without onClick.
 *   <Chip pressed={city === "westfield"} count={12} onClick={…}>Westfield</Chip>
 */
export function Chip({
  pressed,
  count,
  icon,
  surface = "card",
  className,
  children,
  ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "aria-pressed"> & {
  pressed: boolean;
  count?: ReactNode;
  icon?: ReactNode;
  surface?: "card" | "paper";
}) {
  return (
    <button type="button" {...rest} aria-pressed={pressed} className={clsx(chipClass(pressed, surface), className)}>
      {icon}
      {children}
      {count !== undefined && <span className="tabular-nums chip-count">{count}</span>}
    </button>
  );
}
