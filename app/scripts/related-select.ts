/**
 * Related journeys (roadmap T.10): which browser specs a changed file can affect. Pure functions, no file or process access, so
 * app/scripts/related-select.test.ts can drive them with a made-up map and graph. The file system and the command line are in
 * scripts/related-graph.ts and scripts/related.ts.
 *
 * How a source file is tied to a page (docs/evidence/T.10/README.md says why):
 *   1. The route tables (src/app/router.tsx for the trip app, src/portal/PortalApp.tsx for the portal) say which module draws each
 *      route: `parseRouteTable`.
 *   2. The import graph says which files that module pulls in (static and dynamic imports): a file "reaches" a route when it is in
 *      the closure of the route's module(s).
 *   3. A file the app's entry pulls in on every page (the shell: the entry, the router's own imports, whatever those import)
 *      reaches every page. So does a file that reaches a large share of the routes (FALLBACK_SHARE). Both answer the fallback:
 *      the core journeys (`--grep @core`).
 *   4. The map (e2e/related-map.json, made by `npm run e2e:map`) says which routes each spec opened.
 */

/** A route a spec can open, as the key the map stores: `trip:/itinerary/:date`, `portal:/admin/trips`. */
export type RouteKey = string;

export interface RouteEntry {
  /** The route's path with a leading slash, as the route table spells it (`/itinerary/:date`, `/plan/edit/*`, `/`). */
  pattern: string;
  /** Module specifiers (as imported in the table's file) of the page(s) that draw it. */
  specifiers: string[];
}

/** import graph: file → the files it imports. `static` are loaded with it, `dynamic` are `import()` calls (lazy chunks). */
export type Graph = Record<string, { static: string[]; dynamic: string[] }>;

export interface AppModel {
  /** The files the app starts from: loaded on every page. */
  roots: string[];
  /** Route pattern → the files that draw it (resolved from the specifiers). */
  routes: { pattern: string; entries: string[] }[];
}

export interface SpecEntry {
  /** A short hash of the spec file when the map was made: a different one now means the map is older than the spec. */
  hash: string;
  /** The routes the spec opened, as `app:pattern`. Empty when it opens no page (API-only). */
  routes: RouteKey[];
  /** How many of its tests carry `@core`. */
  core: number;
}

export interface RelatedMap {
  generated: { command: string; at: string; commit: string; note: string };
  specs: Record<string, SpecEntry>;
}

/** A file that reaches this share of an app's routes (or of the specs, for a helper) counts as "every page". See the evidence. */
export const FALLBACK_SHARE = 0.4;

// ---- the route table -------------------------------------------------------------------------------------------------

/** `export const NAME = "value"` lines, for the path constants the route table uses (TRIP_HUB, MORE_HUB, ...). */
export function readStringConsts(source: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of source.matchAll(/export const ([A-Z_]+)\s*=\s*"([^"]*)"/g)) out[m[1]] = m[2];
  return out;
}

/** Local name → module specifier, from `import X from "p"` and `import { A, B as C } from "p"` (type imports left out). */
export function readImports(source: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of source.matchAll(/import\s+(?!type\b)([^;"']+?)\s+from\s+["']([^"']+)["']/g)) {
    const [, clause, spec] = m;
    const braces = /\{([^}]*)\}/.exec(clause);
    const def = clause.replace(/\{[^}]*\}/, "").replace(/,/g, "").trim();
    if (def && !def.startsWith("*")) out[def] = spec;
    if (braces)
      for (const part of braces[1].split(",")) {
        const [name, alias] = part.trim().split(/\s+as\s+/);
        if (name && !name.startsWith("type ")) out[alias ?? name] = spec;
      }
  }
  return out;
}

/**
 * The routes a table draws, line by line. A route is a line with `path: ...` or `index: true` that names its page either as
 * `import("@/pages/X")` (a lazy route) or as `element: <Name />` (an imported component). A line with neither (a redirect, a
 * parent route) is not a page. `consts` resolves `TRIP_HUB.slice(1)`; the one `SETTINGS_SECTIONS.map(...)` line, whose paths are
 * made from a list, is the pattern `/settings/:section`.
 */
/** In a route's specifiers: the route table's own file. */
export const SELF = "<this file>";

export function parseRouteTable(source: string, consts: Record<string, string>): RouteEntry[] {
  const imports = readImports(source);
  const out: RouteEntry[] = [];
  for (const line of source.split("\n")) {
    if (/^\s*(\/\/|\*|\/\*)/.test(line)) continue;
    let pattern: string | undefined;
    if (/\bindex:\s*true\b/.test(line)) pattern = "/";
    else {
      const lit = /\bpath:\s*"([^"]*)"/.exec(line);
      const konst = /\bpath:\s*([A-Z_]+)\.slice\(1\)/.exec(line);
      if (lit) pattern = lit[1] === "/" ? "/" : `/${lit[1].replace(/^\//, "")}`;
      else if (konst && consts[konst[1]] !== undefined) pattern = consts[konst[1]];
      else if (/\bpath:\s*s\.to\.slice\(1\)/.test(line)) pattern = "/settings/:section";
    }
    if (pattern === undefined) continue;
    const specifiers = [...line.matchAll(/import\(\s*"([^"]+)"\s*\)/g)].map((m) => m[1]);
    const element = /element:\s*<([A-Z]\w*)/.exec(line)?.[1];
    if (element && imports[element]) specifiers.push(imports[element]);
    // A page declared in the route table's own file (a small wrapper) is drawn by that file.
    else if (element && new RegExp(`\\bfunction ${element}\\b`).test(source)) specifiers.push(SELF);
    if (specifiers.length === 0 || /Navigate/.test(line)) continue;
    out.push({ pattern, specifiers: [...new Set(specifiers)] });
  }
  return out;
}

/** Addresses the Worker serves itself, never the app's catch-all page: a spec that opens one has opened no route. */
export const WORKER_PAGES = ["invite", "api", "sign-in", "sign-out"];

/** The route of `pathname` in a table, the way the router ranks them: a fixed segment beats `:param`, which beats `*`. */
export function matchRoute(pathname: string, patterns: string[]): string | undefined {
  const segs = pathname.split("/").filter(Boolean);
  if (segs.length && WORKER_PAGES.includes(segs[0])) return undefined;
  let best: { pattern: string; score: number } | undefined;
  for (const pattern of patterns) {
    const ps = pattern.split("/").filter(Boolean);
    let score = 0;
    let ok = true;
    let i = 0;
    for (; i < ps.length; i++) {
      const p = ps[i];
      if (p === "*") {
        score -= 1;
        i = segs.length; // a splat takes the rest, including nothing
        break;
      }
      if (i >= segs.length) {
        ok = false;
        break;
      }
      if (p.startsWith(":")) score += 2;
      else if (p === segs[i]) score += 3;
      else {
        ok = false;
        break;
      }
    }
    if (ok && ps[ps.length - 1] !== "*" && ps.length !== segs.length) ok = false;
    if (ok && (!best || score > best.score)) best = { pattern, score };
  }
  return best?.pattern;
}

/** The map key of an address: `trip:/itinerary/:date`. A host that starts with `portal.` is the portal; any other is a trip. */
export function routeKeyOf(url: string, tripPatterns: string[], portalPatterns: string[]): RouteKey | undefined {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return undefined;
  }
  if (!/^https?:$/.test(u.protocol)) return undefined;
  const portal = u.hostname.startsWith("portal.");
  const hit = matchRoute(u.pathname, portal ? portalPatterns : tripPatterns);
  return hit === undefined ? undefined : `${portal ? "portal" : "trip"}:${hit}`;
}

// ---- the import graph ------------------------------------------------------------------------------------------------

/** Every file reached from `from`. `stopAt` files are not entered (they are another route's page). */
export function closure(graph: Graph, from: string[], opts: { dynamic: boolean; stopAt?: Set<string> }): Set<string> {
  const seen = new Set<string>();
  const todo = [...from];
  while (todo.length) {
    const f = todo.pop() as string;
    if (seen.has(f)) continue;
    seen.add(f);
    const node = graph[f];
    if (!node) continue;
    for (const next of [...node.static, ...(opts.dynamic ? node.dynamic : [])]) if (!opts.stopAt?.has(next) && !seen.has(next)) todo.push(next);
  }
  return seen;
}

// ---- the choice ------------------------------------------------------------------------------------------------------

export interface SelectInput {
  map: RelatedMap;
  graph: Graph;
  apps: Record<string, AppModel>;
  /** The spec files that exist now, with their hashes. */
  specs: Record<string, string>;
  /** Changed files, relative to app/ (`src/pages/X.tsx`, `e2e/x.spec.ts`). */
  changed: string[];
  share?: number;
}

export interface Selection {
  /** Specs to run (app-relative). Empty and no fallback: no journey is related. */
  specs: string[];
  /** Why the core journeys are the answer, one line per cause; empty when there is no fallback. */
  fallback: string[];
  /** The specs `--grep @core` runs, listed when `fallback` says so. */
  core: string[];
  /** Files that select nothing, with the reason. */
  ignored: { file: string; why: string }[];
  /** Notes on the map: specs it does not know, or knows an older version of. */
  stale: { unmapped: string[]; older: string[] };
}

const isSpec = (f: string) => /^e2e\/[^/]+\.spec\.ts$/.test(f);
const isTest = (f: string) => /\.test\.tsx?$/.test(f);

export function selectRelated(input: SelectInput): Selection {
  const { map, graph, apps, specs: current, changed } = input;
  const share = input.share ?? FALLBACK_SHARE;
  const specs = new Set<string>();
  const fallback: string[] = [];
  const ignored: { file: string; why: string }[] = [];

  const specFiles = Object.keys(current);
  // each app: the shell, and what each route draws
  const shell: Record<string, Set<string>> = {};
  const reach: Record<string, Record<string, Set<string>>> = {};
  for (const [name, app] of Object.entries(apps)) {
    const entries = new Set(app.routes.flatMap((r) => r.entries));
    shell[name] = closure(graph, app.roots, { dynamic: false, stopAt: entries });
    reach[name] = Object.fromEntries(app.routes.map((r) => [r.pattern, closure(graph, r.entries, { dynamic: true })]));
  }
  const specsOf = (key: RouteKey) => Object.entries(map.specs).filter(([f, s]) => s.routes.includes(key) && f in current).map(([f]) => f);

  for (const file of changed) {
    if (isSpec(file)) {
      // a spec that changed always runs, mapped or not; one that was deleted has nothing to run
      if (file in current) specs.add(file);
      else ignored.push({ file, why: "a deleted spec: nothing to run" });
    } else if (file.startsWith("e2e/")) {
      const users = specFiles.filter((s) => closure(graph, [s], { dynamic: true }).has(file));
      if (users.length === 0) ignored.push({ file, why: "no spec imports it" });
      else if (users.length / specFiles.length >= share) fallback.push(`${file}: a helper ${users.length} of ${specFiles.length} specs import`);
      else for (const s of users) specs.add(s);
    } else if (file.startsWith("src/")) {
      if (isTest(file)) {
        ignored.push({ file, why: "a unit test: no journey draws it" });
        continue;
      }
      let used = false;
      for (const [name, app] of Object.entries(apps)) {
        if (shell[name].has(file)) {
          used = true;
          fallback.push(`${file}: part of the ${name} app's shell, drawn on every page`);
          continue;
        }
        const hit = app.routes.filter((r) => reach[name][r.pattern].has(file));
        if (hit.length === 0) continue;
        used = true;
        if (hit.length / app.routes.length >= share) fallback.push(`${file}: reaches ${hit.length} of ${app.routes.length} ${name} routes`);
        else for (const r of hit) for (const s of specsOf(`${name}:${r.pattern}`)) specs.add(s);
      }
      if (!used) ignored.push({ file, why: "no page imports it" });
    } else {
      ignored.push({ file, why: "not a page file (src/ or e2e/)" });
    }
  }

  const core = specFiles.filter((f) => (map.specs[f]?.core ?? 0) > 0).sort();
  return {
    specs: [...specs].sort(),
    fallback: [...new Set(fallback)],
    core: fallback.length ? core : [],
    ignored,
    stale: {
      unmapped: specFiles.filter((f) => !map.specs[f]).sort(),
      older: specFiles.filter((f) => map.specs[f] && map.specs[f].hash !== current[f]).sort(),
    },
  };
}

/** The lines the command and the Stop hook print for a selection. `command` is what to run to run it. */
export function formatSelection(sel: Selection, command: string): string[] {
  const lines: string[] = [];
  if (sel.fallback.length) {
    lines.push("Fallback: the core journeys (npx playwright test --grep @core), because a changed file is drawn on every page or on most:");
    for (const f of sel.fallback) lines.push(`  ${f}`);
    lines.push(`  core journeys (${sel.core.length} specs): ${sel.core.join(" ")}`);
  }
  if (sel.specs.length) lines.push(`Related journeys (${sel.specs.length}): ${sel.specs.join(" ")}`);
  if (!sel.fallback.length && !sel.specs.length) lines.push("No journey is related to these files.");
  for (const i of sel.ignored) lines.push(`  not selecting ${i.file}: ${i.why}`);
  if (sel.stale.unmapped.length) lines.push(`The map does not know ${sel.stale.unmapped.join(", ")} (made after it); a changed one is always selected. Remake the map: npm run e2e:map`);
  if (sel.stale.older.length) lines.push(`The map is older than ${sel.stale.older.join(", ")} (changed since it was made). Remake the map: npm run e2e:map`);
  if (sel.fallback.length || sel.specs.length) lines.push(`Run: ${command}`);
  return lines;
}
