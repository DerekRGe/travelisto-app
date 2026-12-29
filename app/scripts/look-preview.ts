/**
 * `npm run agent -- look-preview <theme.json> [--out <dir>]` (roadmap 5.17): draws a look as PNGs so the assistant can LOOK at the
 * artwork it drew before proposing it (.claude/skills/trip-look/SKILL.md). Local only: no network, no trip, no token.
 *
 * The theme is checked with the same schema a trip's look is (src/shared/theme.ts); a look that would be refused is refused here too,
 * with the reasons. It writes, in light and dark:
 *   emblem-<mode>.png    the logo tile at 256, 64 and 32 px on the look's page colour (seal letters if the look has them, else its mark)
 *   hero-<mode>.png      the drawing as the Home page draws it, in the accent colour on the page colour
 *   backdrop-<mode>.png  the backdrop tiled behind a page at the strength the app uses, with a card on top, and a strong strip above
 *                        it to see the drawing itself
 * and backdrop-seams.png: nine tiles at twice their size, strong, with the tile edges marked, to check the pattern joins.
 *
 * Every shape comes from the same functions the app and the Worker draw with (src/shared/brand-art.ts, src/shared/theme-art.ts).
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { heroArtOf, heroSvg, markInnerSvg } from "../src/shared/brand-art";
import { BACKDROPS, ThemeSchema, resolveRoles, type Mode, type Theme } from "../src/shared/theme";
import { fmt } from "../src/shared/theme-art";
import { UsageError, type Io } from "./plan";

/** The backdrop's strength in the app (`--motif`, src/shared/theme.ts), and a strong one to see the drawing. */
const MOTIF: Record<Mode, number> = { light: 0.07, dark: 0.08 };
const STRONG = 0.55;

const svg = (w: number, h: number, body: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`;

/** The logo tile at `size` px, its top-left corner at (x, y). */
function logoAt(theme: Theme, mode: Mode, x: number, y: number, size: number): string {
  const r = resolveRoles(theme, mode);
  const inner = markInnerSvg({ seal: theme.seal, hero: theme.hero, own: theme.art?.hero, glyph: r["on-accent"], tile: r["accent-fill"] });
  return `<g transform="translate(${x} ${y}) scale(${fmt(size / 64)})"><rect x="2" y="2" width="60" height="60" rx="14" fill="${r["accent-fill"]}"/>${inner}</g>`;
}

/** The look's backdrop as an SVG <pattern> of its paths (own) or of a built-in file's paths, stroked in `colour`. */
function backdropPattern(theme: Theme, id: string, colour: string, scale = 1): { defs: string; size: [number, number] } | null {
  if (theme.backdrop === "own" && theme.art?.backdrop) {
    const b = theme.art.backdrop;
    const [w, h] = b.size;
    const paths = b.paths.map((d) => `<path d="${d}"/>`).join("");
    return {
      size: [w * scale, h * scale],
      defs: `<pattern id="${id}" width="${w * scale}" height="${h * scale}" patternUnits="userSpaceOnUse" viewBox="0 0 ${w} ${h}"><g fill="none" stroke="${colour}" stroke-width="${fmt(b.width ?? 1)}" stroke-linecap="round" stroke-linejoin="round">${paths}</g></pattern>`,
    };
  }
  if (theme.backdrop === "own" || theme.backdrop === "none") return null;
  const file = BACKDROPS[theme.backdrop].file;
  const text = readFileSync(path.join(import.meta.dirname, "..", "public", file), "utf8");
  const [w, h] = BACKDROPS[theme.backdrop].size.split(" ").map((s) => Number.parseFloat(s));
  const inner = text.replace(/^[\s\S]*?<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "").replaceAll('stroke="#000"', `stroke="${colour}"`);
  return { size: [w * scale, h * scale], defs: `<pattern id="${id}" width="${w * scale}" height="${h * scale}" patternUnits="userSpaceOnUse" viewBox="0 0 ${w} ${h}">${inner}</pattern>` };
}

function emblemSvg(theme: Theme, mode: Mode): string {
  const paper = resolveRoles(theme, mode).paper;
  return svg(520, 300, `<rect width="520" height="300" fill="${paper}"/>${logoAt(theme, mode, 22, 22, 256)}${logoAt(theme, mode, 310, 118, 64)}${logoAt(theme, mode, 410, 134, 32)}`);
}

function heroImageSvg(theme: Theme, mode: Mode): string | null {
  const art = heroArtOf(theme.hero, theme.art?.hero);
  if (!art) return null;
  const r = resolveRoles(theme, mode);
  return svg(840, 400, `<rect width="840" height="400" fill="${r.paper}"/><g transform="translate(20 20)">${heroSvg(art, r.accent, 800)}</g>`);
}

function backdropSvg(theme: Theme, mode: Mode): string {
  const r = resolveRoles(theme, mode);
  const strong = backdropPattern(theme, "strong", r.ink);
  const faint = backdropPattern(theme, "faint", r.ink);
  const W = 960;
  const H = 600;
  const defs = `<defs>${strong?.defs ?? ""}${faint?.defs ?? ""}</defs>`;
  const strip = strong ? `<rect width="${W}" height="160" fill="url(#strong)" opacity="${STRONG}"/>` : "";
  const page = faint ? `<rect y="160" width="${W}" height="${H - 160}" fill="url(#faint)" opacity="${MOTIF[mode]}"/>` : "";
  const card = `<rect x="80" y="260" width="520" height="220" rx="18" fill="${r.card}" stroke="${r["card-edge"]}"/><rect x="112" y="300" width="300" height="22" rx="6" fill="${r.ink}"/><rect x="112" y="340" width="420" height="12" rx="4" fill="${r["ink-3"]}"/><rect x="112" y="364" width="380" height="12" rx="4" fill="${r["ink-3"]}"/><rect x="112" y="420" width="140" height="36" rx="18" fill="${r["accent-fill"]}"/>`;
  const line = `<line x1="0" y1="160" x2="${W}" y2="160" stroke="${r.line}"/>`;
  return svg(W, H, `${defs}<rect width="${W}" height="${H}" fill="${r.paper}"/>${strip}${page}${line}${card}`);
}

function seamsSvg(theme: Theme): string | null {
  const p = backdropPattern(theme, "tile", "#1a1a1a", 2);
  if (!p) return null;
  const [w, h] = p.size;
  const W = w * 3;
  const H = h * 3;
  const edges = [1, 2].map((i) => `<line x1="${w * i}" y1="0" x2="${w * i}" y2="${H}"/><line x1="0" y1="${h * i}" x2="${W}" y2="${h * i}"/>`).join("");
  return svg(W, H, `<defs>${p.defs}</defs><rect width="${W}" height="${H}" fill="#ffffff"/><rect width="${W}" height="${H}" fill="url(#tile)"/><g stroke="#e0457b" stroke-width="1" stroke-dasharray="4 4" opacity="0.6">${edges}</g>`);
}

/** Check `input` as a look and draw it into `outDir`. Returns the files written, or the reasons the look is refused. */
export async function lookPreview(input: unknown, outDir: string): Promise<{ ok: true; files: string[] } | { ok: false; problems: string[] }> {
  const r = ThemeSchema.safeParse(input);
  if (!r.success) return { ok: false, problems: r.error.issues.map((i) => `${i.path.join(".") || "theme"}: ${i.message}`) };
  const theme = r.data;
  if (theme.art?.hero?.image || theme.art?.backdrop?.image) return { ok: false, problems: ["Image artwork needs the browser preview in the Look picker; the offline path preview cannot read stored images."] };
  mkdirSync(outDir, { recursive: true });
  const images: [string, string | null][] = [];
  for (const mode of ["light", "dark"] as const) {
    images.push([`emblem-${mode}.png`, emblemSvg(theme, mode)], [`hero-${mode}.png`, heroImageSvg(theme, mode)], [`backdrop-${mode}.png`, backdropSvg(theme, mode)]);
  }
  images.push(["backdrop-seams.png", seamsSvg(theme)]);
  const files: string[] = [];
  for (const [name, text] of images) {
    if (!text) continue;
    const file = path.join(outDir, name);
    writeFileSync(file, await sharp(Buffer.from(text)).png().toBuffer());
    files.push(file);
  }
  return { ok: true, files };
}

/** `agent look-preview <theme.json> [--out <dir>]`: prints each file written; exit 1 with the reasons when the look is refused. */
export async function lookPreviewCommand(argv: string[], io: Io): Promise<number> {
  const args = [...argv];
  const i = args.indexOf("--out");
  const out = i >= 0 ? args.splice(i, 2)[1] : "look-preview";
  const file = args.find((a) => !a.startsWith("--"));
  if (!file || !out) throw new UsageError("usage: agent look-preview <theme.json> [--out <dir>]");
  let theme: unknown;
  try {
    theme = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new UsageError(`${file} is not a JSON file.`);
  }
  const r = await lookPreview(theme, out);
  if (!r.ok) {
    io.out("The look would be refused:");
    for (const p of r.problems) io.out(`  ${p}`);
    return 1;
  }
  for (const f of r.files) io.out(f);
  return 0;
}
