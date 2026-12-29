/// <reference types="vite/client" />
/**
 * The migration files, bundled into the Worker as text. Vite builds the Worker (`@cloudflare/vite-plugin`), so
 * `import.meta.glob` with `?raw` inlines every `migrations/*.sql` into the Worker bundle at build time: no Text
 * rule in wrangler.jsonc, no generated file to keep in step, nothing read at run time. The same line works under
 * Vitest (also Vite). A new file in `migrations/` is picked up by the next build with no edit here.
 *
 * Files sort by name, which is their order (`0001_…` to `00NN_…`).
 *
 * A file named `*.shared.sql` holds tables that exist once for every trip (the trips index, the theme gallery,
 * accounts). The shared database (D1) applies every file; a trip database skips the shared ones.
 */
export interface Migration {
  name: string;
  sql: string;
}

const files = import.meta.glob("../../migrations/*.sql", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

/** True for a migration that belongs to the shared database only. */
export const isSharedOnly = (name: string) => name.endsWith(".shared.sql");

export const MIGRATIONS: readonly Migration[] = Object.entries(files)
  .map(([path, sql]) => ({ name: path.split("/").pop() as string, sql }))
  .filter((m) => !isSharedOnly(m.name))
  .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
