import clsx from "clsx";
import { lookImageUrl } from "@/shared/look-image";
import { backdropImage, backdropSize } from "@/shared/theme-art";
import { useId, useState, useSyncExternalStore } from "react";
import { currentTheme, pageIcon, subscribePageIcon } from "@/lib/trip-theme";
import { heroArtOf, markNodes, sealFontSize, type HeroArt as HeroArtData, type MarkNode } from "@/shared/brand-art";
import type { HeroId } from "@/shared/theme";
import { fmt, HERO_STROKE, type OwnBackdrop, type OwnHero } from "@/shared/theme-art";

/**
 * The trip's hero line drawing (its theme's `hero`, drawn from src/shared/brand-art.ts, or the look's own drawing: roadmap 5.17):
 * decorative, colour via currentColor, kept faint (text-ink/10). Renders nothing when the theme has none.
 */
export function HeroArt({ className, art }: { className?: string; /** A drawing other than this page's own (the theme picker's preview); null draws none. */ art?: HeroArtData | null }) {
  const maskId = `hero-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const page = currentTheme();
  const drawing = art !== undefined ? art : heroArtOf(page.hero, page.art);
  if (!drawing) return null;
  if (drawing.image) return (
    <svg viewBox="0 0 160 72" aria-hidden className={clsx("pointer-events-none select-none", className)}>
      <defs><mask id={maskId} style={{ maskType: "alpha" }} x="0" y="0" width="160" height="72" maskUnits="userSpaceOnUse"><image href={lookImageUrl(drawing.image)} width="160" height="72" preserveAspectRatio="xMidYMid meet" /></mask></defs>
      <rect width="160" height="72" fill="currentColor" mask={`url(#${maskId})`} />
    </svg>
  );
  return (
    <svg viewBox="0 0 160 72" fill="none" aria-hidden className={clsx("pointer-events-none select-none", className)}>
      <g stroke="currentColor" strokeWidth={HERO_STROKE} strokeLinecap="round" strokeLinejoin="round">
        {drawing.strokes.map((d, i) => (
          <path key={`${i}-${d}`} d={d} />
        ))}
      </g>
      {drawing.dots.length > 0 && (
        <g fill="currentColor" transform={drawing.dotsTransform}>
          {drawing.dots.map(([cx, cy, r], i) => (
            <circle key={`${i}-${cx},${cy}`} cx={cx} cy={cy} r={r} />
          ))}
        </g>
      )}
    </svg>
  );
}

function Node({ n, glyph, tile }: { n: MarkNode; glyph: string; tile: string }) {
  const fill = n.paint === "glyph-fill";
  const stroke = n.paint === "glyph-stroke" ? glyph : tile;
  const paint = fill ? { fill: glyph } : { fill: "none", stroke, strokeWidth: n.w ?? 2, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  return n.circle ? <circle cx={n.circle[0]} cy={n.circle[1]} r={n.circle[2]} transform={n.transform} {...paint} /> : <path d={n.d} transform={n.transform} {...paint} />;
}

/**
 * The app logo: the trip's own icon when it has one (roadmap 5.13: the same picture as the browser tab and the home screen), else the
 * theme's seal letters, or its hero's mark (built-in or the look's own), on a tile in the accent colour. `colors`: a look's own tile
 * and glyph colours (`#rrggbb`), for a look shown outside its own page (the owner's review card). A `look` given is always drawn as
 * that look's mark: the trip's icon is not part of a look.
 */
export function BrandMark({
  size = 28,
  className,
  look,
  colors,
}: {
  size?: number;
  className?: string;
  /** A look other than this page's own: the theme picker's preview. */
  look?: { seal?: string; hero: HeroId; art?: OwnHero };
  colors?: { tile: string; glyph: string };
}) {
  const icon = useSyncExternalStore(subscribePageIcon, pageIcon, pageIcon);
  const [failedIcon, setFailedIcon] = useState<string>();
  const { seal, hero, art } = look ?? currentTheme();
  if (icon && icon !== failedIcon && !look) {
    return (
      <img
        key={icon}
        src={`/icons/icon-192.png?v=${encodeURIComponent(icon)}`}
        onError={() => setFailedIcon(icon)}
        alt=""
        aria-hidden
        width={size}
        height={size}
        data-brand-icon
        className={clsx("shrink-0 object-cover", className)}
        style={{ borderRadius: `${(size * 14) / 64}px` }}
      />
    );
  }
  const tile = colors?.tile ?? "var(--accent)";
  const glyph = colors?.glyph ?? "var(--on-accent)";
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden className={className}>
      <rect x="2" y="2" width="60" height="60" rx="14" fill={tile} />
      {seal ? (
        <text x="32" y={seal.length >= 3 ? 39 : 41} textAnchor="middle" fontFamily="ui-sans-serif, system-ui, -apple-system, sans-serif" fontSize={sealFontSize(seal)} fontWeight="700" fill={glyph}>
          {seal}
        </text>
      ) : (
        markNodes(hero, art).map((n, i) => <Node key={`${i}-${n.d ?? n.circle}`} n={n} glyph={glyph} tile={tile} />)
      )}
    </svg>
  );
}

/**
 * A small sample of a look's own backdrop tile, repeated across the box as an SVG pattern (the owner's review card), in currentColor.
 * The same paths and stroke the page's backdrop draws (src/shared/theme-art.ts `backdropTileSvg`).
 */
export function BackdropSample({ backdrop, className }: { backdrop: OwnBackdrop; className?: string }) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const [w, h] = backdrop.size;
  if (backdrop.image) return <div aria-hidden className={className} data-backdrop-sample style={{ backgroundColor: "currentColor", maskImage: backdropImage(backdrop), maskSize: backdropSize(backdrop), maskRepeat: "repeat", maskMode: "alpha" }} />;
  return (
    <svg aria-hidden className={className} data-backdrop-sample>
      <defs>
        <pattern id={`bd-${id}`} width={w} height={h} patternUnits="userSpaceOnUse" viewBox={`0 0 ${w} ${h}`}>
          <g fill="none" stroke="currentColor" strokeWidth={fmt(backdrop.width ?? 1)} strokeLinecap="round" strokeLinejoin="round">
            {backdrop.paths.map((d, i) => (
              <path key={`${i}-${d}`} d={d} />
            ))}
          </g>
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill={`url(#bd-${id})`} />
    </svg>
  );
}
