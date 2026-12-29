/**
 * The local preview's accessibility previews (roadmap O.3): text size, reduced motion and colour vision, remembered on this device and applied
 * to the page the developer is looking at. With a device frame chosen they apply inside the frame (same origin, same storage: the page above
 * writes, the frame hears the `storage` event), never to the page above, so the bar stays readable.
 *
 * Only a developer's machine has any of it: `startDevPrefs` is called by the bar's host (components/DevBar.tsx), which exists only where the
 * Worker said so (src/lib/dev-tools.ts). Everything here is a simulation:
 *   - text size scales the root font size, as a browser's or phone's text-size setting does (rem sizes scale; px sizes do not);
 *   - reduced motion sets `data-reduce-motion` on <html>, which the app's CSS (src/index.css) and motion helpers (lib/reduce-motion.ts) honour
 *     beside the `prefers-reduced-motion` media query;
 *   - colour vision is a filter on <html> (an approximation of the eye, not a medical simulation).
 */
import { deviceChoice, inPreviewFrame, onDeviceChoice } from "./dev-devices";
import { tripSettings } from "@/shared/trip-settings";

export const TEXT_SIZES = [100, 125, 150, 200] as const;
export const VISIONS = ["none", "protanopia", "deuteranopia", "tritanopia", "greyscale"] as const;
export type Vision = (typeof VISIONS)[number];

export interface DevPrefs {
  /** Percent of the normal root font size. */
  text: number;
  motion: boolean;
  vision: Vision;
}

export const DEFAULT_PREFS: DevPrefs = { text: 100, motion: false, vision: "none" };

const prefix = () => tripSettings().storagePrefix;
const key = () => `${prefix()}:dev-a11y`;

/** Saved text back into preferences; anything unknown falls back to the normal setting for that part. */
export function parsePrefs(raw: string | null): DevPrefs {
  if (!raw) return DEFAULT_PREFS;
  try {
    const v = JSON.parse(raw) as Partial<DevPrefs>;
    return {
      text: (TEXT_SIZES as readonly number[]).includes(v.text as number) ? (v.text as number) : 100,
      motion: v.motion === true,
      vision: (VISIONS as readonly string[]).includes(v.vision as string) ? (v.vision as Vision) : "none",
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

const listeners = new Set<() => void>();
let cache: { raw: string | null; prefs: DevPrefs } | null = null;

/** The saved preferences: a stable object while nothing changes. */
export function devPrefs(): DevPrefs {
  let raw: string | null;
  try {
    raw = localStorage.getItem(key());
  } catch {
    raw = cache?.raw ?? null;
  }
  if (!cache || cache.raw !== raw) cache = { raw, prefs: parsePrefs(raw) };
  return cache.prefs;
}

export const onDevPrefs = (f: () => void) => {
  listeners.add(f);
  return () => {
    listeners.delete(f);
  };
};

const emit = () => {
  for (const f of [...listeners]) f();
};

export function setDevPrefs(patch: Partial<DevPrefs>) {
  const next = { ...devPrefs(), ...patch };
  const raw = JSON.stringify(next);
  try {
    localStorage.setItem(key(), raw);
  } catch {
    // storage blocked: the choice holds until the page is closed
  }
  cache = { raw, prefs: parsePrefs(raw) };
  refresh();
}

/** Each filter is a colour matrix (Machado et al. 2009, severity 1.0) in the page; greyscale is the CSS one. */
const MATRICES: Record<Exclude<Vision, "none" | "greyscale">, string> = {
  protanopia: "0.567 0.433 0 0 0  0.558 0.442 0 0 0  0 0.242 0.758 0 0  0 0 0 1 0",
  deuteranopia: "0.625 0.375 0 0 0  0.7 0.3 0 0 0  0 0.3 0.7 0 0  0 0 0 1 0",
  tritanopia: "0.95 0.05 0 0 0  0 0.433 0.567 0 0  0 0.475 0.525 0 0  0 0 0 1 0",
};
const SVG = "http://www.w3.org/2000/svg";
const FILTERS_ID = "dev-vision-filters";

/** The CSS `filter` value for a colour vision choice. */
export const filterFor = (v: Vision): string => (v === "none" ? "" : v === "greyscale" ? "grayscale(1)" : `url(#dev-vision-${v})`);

function ensureFilters(doc: Document) {
  if (doc.getElementById(FILTERS_ID)) return;
  const svg = doc.createElementNS(SVG, "svg");
  svg.setAttribute("id", FILTERS_ID);
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("width", "0");
  svg.setAttribute("height", "0");
  svg.style.position = "absolute";
  for (const [name, values] of Object.entries(MATRICES)) {
    const f = doc.createElementNS(SVG, "filter");
    f.setAttribute("id", `dev-vision-${name}`);
    f.setAttribute("color-interpolation-filters", "linearRGB");
    const m = doc.createElementNS(SVG, "feColorMatrix");
    m.setAttribute("type", "matrix");
    m.setAttribute("values", values);
    f.append(m);
    svg.append(f);
  }
  doc.body.append(svg);
}

/** Puts the preferences on the page, or takes them all off (`null`). */
export function applyPrefs(doc: Document, prefs: DevPrefs | null) {
  const root = doc.documentElement;
  const p = prefs ?? DEFAULT_PREFS;
  root.style.fontSize = p.text === 100 ? "" : `${p.text}%`;
  if (p.motion) root.dataset.reduceMotion = "reduce";
  else delete root.dataset.reduceMotion;
  if (p.vision !== "none") ensureFilters(doc);
  root.style.filter = filterFor(p.vision);
}

/** Whether this page is the one the preferences belong to: the framed app, or the page itself when no device is chosen. */
const applies = () => inPreviewFrame() || deviceChoice() === null;

function refresh() {
  applyPrefs(document, applies() ? devPrefs() : null);
  emit();
}

/**
 * Starts applying the preferences to this page and keeping them current. Called only where the developer tools exist. Inside the frame, a
 * change of the theme made above reloads the frame (the theme is read once, when the app starts). Returns the cleanup.
 */
export function startDevPrefs(): () => void {
  refresh();
  const offDevice = onDeviceChoice(refresh);
  const onStorage = (e: StorageEvent) => {
    if (e.key === key()) {
      cache = null;
      refresh();
    } else if (e.key === `${prefix()}:theme` && inPreviewFrame()) location.reload();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    offDevice();
    window.removeEventListener("storage", onStorage);
    applyPrefs(document, null);
    emit();
  };
}

/** The words for what is set, for the bar's summary line: nothing when everything is normal. */
export function activePrefs(p: DevPrefs, words: { text: (pct: number) => string; motion: string; vision: Record<Vision, string> }): string[] {
  return [...(p.text !== 100 ? [words.text(p.text)] : []), ...(p.motion ? [words.motion] : []), ...(p.vision !== "none" ? [words.vision[p.vision]] : [])];
}
