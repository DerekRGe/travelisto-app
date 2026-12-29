/**
 * A file's imports, read from its text, and where a specifier points (roadmap T.10, V.9). No disk access: the caller says which
 * files exist, so related-graph.ts can ask the working tree and test-review-context.ts a commit's tree.
 */
import path from "node:path";

const EXTENSIONS = [".ts", ".tsx", ".js", ".mjs", ".css", ""];
const INDEXES = ["/index.ts", "/index.tsx"];

/** The module specifiers a file's source imports: `static` ones load with it, `dynamic` ones are `import()` calls. */
export function scanImports(source: string): { static: string[]; dynamic: string[] } {
  const stat = new Set<string>();
  const dyn = new Set<string>();
  for (const m of source.matchAll(/(?:^|[;\n])\s*(?:import|export)\s+(type\s+)?(?:[^;'"]*?\s+from\s+)?["']([^"']+)["']/g)) if (!m[1]) stat.add(m[2]);
  for (const m of source.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)) dyn.add(m[1]);
  return { static: [...stat], dynamic: [...dyn] };
}

/** `@/x` → `src/x`; `./x` and `../x` against the importing file; a package name stays out (undefined). */
export function resolveSpecifier(from: string, spec: string, exists: (file: string) => boolean, isDirectory: (file: string) => boolean = () => false): string | undefined {
  let base: string;
  if (spec.startsWith("@/")) base = `src/${spec.slice(2)}`;
  else if (spec.startsWith(".")) base = path.posix.normalize(path.posix.join(path.posix.dirname(from), spec));
  else return undefined;
  for (const ext of EXTENSIONS) if (exists(base + ext) && !isDirectory(base + ext)) return base + ext;
  for (const idx of INDEXES) if (exists(base + idx)) return base + idx;
  return undefined;
}
