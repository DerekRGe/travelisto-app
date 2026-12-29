/**
 * Writes the wrangler config a PR preview is uploaded with (F13), from the base branch's wrangler.jsonc,
 * never from the PR's build output: a config can name a build command, which wrangler would run with
 * the upload credentials.
 *
 *   tsx scripts/smoke/preview-config.ts --artifact pr-artifact/dist --out preview.wrangler.json
 */
import { writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { unstable_readConfig } from "wrangler";

export function previewConfig(wranglerPath: string, artifact: string, out: string) {
  const c = unstable_readConfig({ config: wranglerPath });
  const from = (p: string) => relative(resolve(out, ".."), resolve(artifact, p));
  return {
    name: c.name,
    compatibility_date: c.compatibility_date,
    compatibility_flags: c.compatibility_flags,
    // Already bundled by the build; wrangler uploads it as it was smoke tested.
    main: from("trip_engine_app/index.js"),
    no_bundle: true,
    rules: [{ type: "ESModule", globs: ["**/*.js", "**/*.mjs"] }],
    assets: { ...c.assets, directory: from("client") },
    vars: c.vars,
    d1_databases: c.d1_databases.map((d: { binding: string; database_name?: string; database_id?: string }) => ({ binding: d.binding, database_name: d.database_name, database_id: d.database_id })),
    r2_buckets: c.r2_buckets.map((b: { binding: string; bucket_name?: string }) => ({ binding: b.binding, bucket_name: b.bucket_name })),
    ai: c.ai ? { binding: c.ai.binding } : undefined,
    preview_urls: c.preview_urls,
    observability: c.observability,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (name: string) => process.argv[process.argv.indexOf(`--${name}`) + 1];
  const out = resolve(arg("out"));
  writeFileSync(out, JSON.stringify(previewConfig(join(import.meta.dirname, "..", "..", "wrangler.jsonc"), resolve(arg("artifact")), out), null, 2));
}
