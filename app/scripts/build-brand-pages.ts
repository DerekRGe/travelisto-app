/**
 * Writes the static pages the public brand/ Worker serves (they can't sit behind Access). The pages
 * themselves are in scripts/brand-pages.ts; scripts/brand-pages.test.ts fails while brand/public is stale.
 * The deploy job publishes brand/ after the app; by hand:
 *
 *   npx tsx scripts/build-brand-pages.ts && cd ../brand && npx --prefix ../app wrangler deploy
 */
import fs from "node:fs";
import path from "node:path";
import { brandPages } from "./brand-pages";

const out = path.resolve(import.meta.dirname, "..", "..", "brand", "public");
const pages = brandPages();
for (const [file, html] of Object.entries(pages)) fs.writeFileSync(path.join(out, file), html);
console.log(`✓ wrote ${Object.keys(pages).join(", ")} to ${path.relative(process.cwd(), out)}`);
