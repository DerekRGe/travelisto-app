/** A static asset of this exact deployment, read by the Worker itself (never through the asset gate). */
import type { Env } from "./env";
import { devAllowed } from "./dev";

/** Marks the Worker's own request to the local dev server, so the asset gate lets it read private.json there. */
export const DEV_INTERNAL = "x-dev-internal-asset";

export async function deployedAsset(env: Env, origin: string, path: string): Promise<Response> {
  const res = await env.ASSETS.fetch(new Request(`https://assets.local${path}`));
  // Local `vite dev` has no ASSETS copy of public/: ask the dev server itself (dev only). That request
  // comes back through the asset gate, which lets it read private.json only in local dev.
  return !res.ok && devAllowed(env, new URL(origin)) ? fetch(new URL(path, origin), { headers: { [DEV_INTERNAL]: "1" } }) : res;
}
