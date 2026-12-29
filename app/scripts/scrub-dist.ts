/** Remove local-development secret files from the generated deployment directory. */
import fs from "node:fs";
import path from "node:path";

const appRoot = path.resolve(import.meta.dirname, "..");
const distRoot = path.join(appRoot, "dist");
const forbidden = new Set([".dev.vars", ".triage.env", ".env"]);

function walk(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(target) : [target];
  });
}

for (const file of walk(distRoot)) {
  const name = path.basename(file);
  if (forbidden.has(name) || name.startsWith(".env.")) fs.rmSync(file);
}

const remaining = walk(distRoot).filter((file) => forbidden.has(path.basename(file)) || path.basename(file).startsWith(".env."));
if (remaining.length) throw new Error(`Secret-like files remain in dist: ${remaining.map((file) => path.relative(appRoot, file)).join(", ")}`);
