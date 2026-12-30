/**
 * The import graph of app/src and app/e2e, and the two apps' route tables read from disk (roadmap T.10). The choice itself is
 * in scripts/related-select.ts; this file is the part that touches files.
 *
 * Imports are read with regular expressions, not a compiler: a name in a comment or a string can add an edge that is not there,
 * which only ever selects more journeys, never fewer. Type-only imports are left out (they are gone at run time).
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { resolveSpecifier, scanImports } from "./import-scan";
import { type AppModel, type Graph, parseRouteTable, readStringConsts, SELF } from "./related-select";

export { resolveSpecifier, scanImports };

let rootDir = "";
const isDir = (rel: string): boolean => {
  try {
    return statSync(path.join(rootDir, rel)).isDirectory();
  } catch {
    return false;
  }
};

function walk(root: string, rel: string, out: string[]): void {
  for (const e of readdirSync(path.join(root, rel), { withFileTypes: true })) {
    const r = `${rel}/${e.name}`;
    if (e.isDirectory()) walk(root, r, out);
    else if (/\.(tsx?|css)$/.test(e.name)) out.push(r);
  }
}

/** The graph of every .ts, .tsx and .css file under src/ and e2e/. `root` is app/. */
export function buildGraph(root: string): Graph {
  rootDir = root;
  const files: string[] = [];
  for (const dir of ["src", "e2e"]) if (existsSync(path.join(root, dir))) walk(root, dir, files);
  const exists = (f: string) => existsSync(path.join(root, f));
  const graph: Graph = {};
  for (const f of files) {
    const src = f.endsWith(".css") ? "" : readFileSync(path.join(root, f), "utf8");
    const imp = scanImports(src);
    const res = (list: string[]) => list.map((s) => resolveSpecifier(f, s, exists, isDir)).filter((x): x is string => Boolean(x));
    graph[f] = { static: res(imp.static), dynamic: res(imp.dynamic) };
  }
  return graph;
}

/** The two apps: the trip app (its entry and router.tsx) and the portal (its entry and PortalApp.tsx). */
export function readApps(root: string): Record<string, AppModel> {
  const exists = (f: string) => existsSync(path.join(root, f));
  const read = (f: string) => readFileSync(path.join(root, f), "utf8");
  const consts = readStringConsts(read("src/app/nav.ts"));
  // main.tsx loads app-main.tsx with `import()` once the trip's settings are in, so both are the entry.
  const model = (entry: string[], table: string): AppModel => ({
    roots: entry,
    routes: parseRouteTable(read(table), consts).map((r) => ({
      pattern: r.pattern,
      entries: r.specifiers.map((s) => (s === SELF ? table : resolveSpecifier(table, s, exists, isDir))).filter((x): x is string => Boolean(x)),
    })),
  });
  return { trip: model(["src/main.tsx", "src/app-main.tsx"], "src/app/router.tsx"), portal: model(["src/portal/main.tsx"], "src/portal/PortalApp.tsx") };
}

/** Every `e2e/*.spec.ts`, with a short hash of its text. */
export function readSpecs(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of readdirSync(path.join(root, "e2e")).sort())
    if (f.endsWith(".spec.ts")) out[`e2e/${f}`] = createHash("sha1").update(readFileSync(path.join(root, "e2e", f))).digest("hex").slice(0, 12);
  return out;
}
