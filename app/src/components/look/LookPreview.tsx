import clsx from "clsx";
import { BedDouble } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import { IconTile } from "@/components/IconTile";
import { BrandMark, HeroArt } from "@/components/Motif";
import { CATEGORY, type Category } from "@/components/map/categories";
import { heroArtOf } from "@/shared/brand-art";
import { themeVars, type Mode, type Theme } from "@/shared/theme";
import type { LookText } from "./text";

const LEGEND: Category[] = ["hotel", "food", "sight", "shop", "transport"];

/**
 * A theme, in miniature: a slice of the trip app made from the app's own parts (the brand mark, the list card's tile, the buttons,
 * the map's category colours, a day's rows) inside a box that carries the candidate theme's custom properties.
 *
 * The properties come from `themeVars`, the same function that writes the colours and fonts into every page the Worker serves
 * (src/shared/theme.ts), so the preview cannot show anything a trip would not be given. They are set on the box through the CSSOM
 * (`el.style.setProperty`), which the page's `style-src-attr 'none'` policy does not govern: no `style="…"` text is ever written.
 * Light and dark are chosen with `mode`; the box is `inert` (a picture, not a control).
 *
 * `compact` is the gallery card's version: the header and one card. `fold` keeps the rest in the page but hides it, always or below laptop
 * width, so a preview held in view above the editor's controls stays short (roadmap D.13).
 */
export function LookPreview({ theme, mode, text, compact = false, fold, className }: { theme: Theme; mode: Mode; text: LookText; compact?: boolean; fold?: "always" | "below-lg"; className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const applied = useRef<string[]>([]);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const vars = themeVars(theme, mode, true);
    for (const old of applied.current) if (!(old in vars)) el.style.removeProperty(`--${old}`);
    for (const [k, v] of Object.entries(vars)) el.style.setProperty(`--${k}`, v);
    el.style.setProperty("color-scheme", mode);
    applied.current = Object.keys(vars);
  }, [theme, mode]);
  const s = text.sample;
  const folded = fold === "always" ? "hidden" : fold === "below-lg" ? "max-lg:hidden" : undefined;
  return (
    <div ref={box} data-testid={compact ? "look-card-preview" : "look-preview"} data-theme={mode} inert className={clsx("look-preview overflow-hidden rounded-2xl border border-line bg-paper font-sans text-ink", className)}>
      <div className="motif-backdrop flex items-center gap-2.5 border-b border-line bg-card px-3 py-2.5">
        <BrandMark size={28} look={{ ...(theme.seal ? { seal: theme.seal } : {}), hero: theme.hero, ...(theme.art?.hero ? { art: theme.art.hero } : {}) }} />
        <span className="font-display text-lead font-semibold">{s.app}</span>
        <span className="ml-auto text-xs text-ink-3">{s.day}</span>
      </div>
      <div className="grid gap-3 p-3">
        {!compact && (
          <div className={clsx("relative", folded)}>
            <HeroArt art={heroArtOf(theme.hero, theme.art?.hero)}className="absolute -top-1 right-0 w-24 text-ink opacity-[0.12]" />
            <div className="font-display text-xl font-semibold leading-tight">{s.title}</div>
          </div>
        )}
        <div className="card flex items-center gap-3 p-3">
          <IconTile icon={BedDouble} tone="gold" />
          <div className="min-w-0 flex-1">
            <div className="font-display text-lead font-semibold leading-snug">{s.card}</div>
            <div className="text-meta text-ink-3">{s.cardMeta}</div>
          </div>
          <span className="rounded-full bg-positive-soft px-2.5 py-0.5 text-xs font-medium text-positive">{s.status}</span>
        </div>
        <div className="flex flex-wrap gap-2">
          <span className="btn btn-primary btn-sm">{s.book}</span>
          <span className="btn btn-secondary btn-sm">{s.later}</span>
          <span className="inline-flex items-center rounded-full bg-highlight-soft px-2.5 text-xs font-medium text-highlight">{text.roles.highlight}</span>
        </div>
        {!compact && (
          <>
            <div className={folded}>
              <div className="mb-1.5 text-xs font-semibold text-ink-2">{s.legend}</div>
              <ul className="flex flex-wrap gap-x-3 gap-y-1.5">
                {LEGEND.map((k) => (
                  <li key={k} className="flex items-center gap-1.5 text-meta text-ink-2">
                    <span className="inline-block size-3 rounded-full" data-category={k} style={{ background: CATEGORY[k].color }} />
                    {s.categories[k as keyof typeof s.categories]}
                  </li>
                ))}
              </ul>
            </div>
            <ol className={clsx("card divide-y divide-line overflow-hidden", folded)}>
              {s.stops.map((name, i) => (
                <li key={name} className="flex items-center gap-3 px-3 py-2.5">
                  <span className="w-11 text-xs tabular-nums text-ink-3">{s.times[i]}</span>
                  <span className={clsx("size-2 flex-none rounded-full", i === 0 ? "bg-accent" : "bg-line-strong")} />
                  <span className={clsx("text-sm", i === 0 && "font-medium text-accent")}>{name}</span>
                </li>
              ))}
            </ol>
          </>
        )}
      </div>
    </div>
  );
}
