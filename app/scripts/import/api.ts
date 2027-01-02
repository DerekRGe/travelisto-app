/**
 * What the importer asks of a running engine, in one place. Everything goes through `fetch` (injected, so a test can answer
 * for the Worker) and is addressed by the trip's own address: every reachable hostname is a trip's.
 *
 * The plan routes are roadmap 3.2's (`PUT /api/plan/source` replaces the draft with a `PlanSource`, `POST /api/plan/check`
 * answers `{ ok, errors, warnings, counts }`, `POST /api/plan/publish` publishes it): if their names or shapes move, this is the
 * only file to change. The rest are routes that already exist: `/api/trip/settings`, `/api/triage/images`, `/api/triage/files/:id`,
 * and the operator routes of `npm run trip-db` (`/api/admin/...`).
 *
 * Who signs in: a run token for one trip (`TRIP_RUN_TOKEN`, roadmap 5.0), or the triage token (`TRIAGE_TOKEN`), for the plan, its photos and the catalogue; the
 * platform admin token (`TRIP_ADMIN_TOKEN`) for the operator routes, and for those only. Bearer secrets read from the environment, never from an argument; a Cloudflare Access service token when Access sits in front (`CF_ACCESS_CLIENT_ID`,
 * `CF_ACCESS_CLIENT_SECRET`); `--as <email>` against a local Worker.
 */
import type { PlanCounts } from "../../src/shared/plan/build";
import type { PlanSource } from "../../src/shared/plan/source";
import { retryDelay } from "../retry-delay";

export interface ApiConfig {
  /** The trip's address, no trailing slash. */
  base: string;
  env: Record<string, string | undefined>;
  fetch: typeof fetch;
  /** Local development only: sign in as this address. */
  as?: string;
  /** How a wait is made (a test passes its own), and where it is said. */
  sleep?: (ms: number) => Promise<void>;
  say?: (line: string) => void;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

/** Headers for a route. `admin` routes need the admin token; the others take a run token or the triage token, never the admin one. */
export function headersFor(cfg: ApiConfig, kind: "admin" | "plan"): Record<string, string> {
  const h: Record<string, string> = {};
  // A run token (roadmap 5.0, `npm run agent -- claim`) reaches one trip's triage routes; it comes first so a run never uses a wider one.
  const token = kind === "admin" ? cfg.env.TRIP_ADMIN_TOKEN : cfg.env.TRIP_RUN_TOKEN || cfg.env.TRIAGE_TOKEN;
  if (cfg.as) h["x-dev-user"] = cfg.as;
  else if (token) h.authorization = `Bearer ${token}`;
  else throw new ApiError(kind === "admin" ? "Set TRIP_ADMIN_TOKEN in the environment (docs/hosting/trip-database.md), or use --as <email> against a local Worker." : "Set TRIP_RUN_TOKEN (a run claimed with `npm run agent -- claim <trip>`) or TRIAGE_TOKEN in the environment, or use --as <email> against a local Worker.");
  if (cfg.env.CF_ACCESS_CLIENT_ID && cfg.env.CF_ACCESS_CLIENT_SECRET) {
    h["CF-Access-Client-Id"] = cfg.env.CF_ACCESS_CLIENT_ID;
    h["CF-Access-Client-Secret"] = cfg.env.CF_ACCESS_CLIENT_SECRET;
  }
  return h;
}

const WAITS = 10;
const LONGEST_WAIT_S = 120;

/**
 * One request, and again when the engine says "too many changes" (429): it allows 120 changes a minute (worker/ratelimit.ts) and a trip has
 * hundreds of photos. Waits as long as `Retry-After` says; a longer wait than two minutes is not that limit, so the answer is handed back.
 */
export async function send(cfg: ApiConfig, path: string, init: RequestInit): Promise<Response> {
  const sleep = cfg.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let tries = 0; ; tries++) {
    const res = await cfg.fetch(cfg.base + path, init);
    const seconds = Math.ceil(retryDelay(res.headers.get("retry-after")) / 1000);
    if (res.status !== 429 || tries >= WAITS || seconds > LONGEST_WAIT_S) return res;
    await res.body?.cancel();
    cfg.say?.(`  the engine's limit of changes a minute is reached; going on in ${seconds} s`);
    await sleep(seconds * 1000);
  }
}

async function call(cfg: ApiConfig, kind: "admin" | "plan", method: string, path: string, body?: BodyInit, extra: Record<string, string> = {}): Promise<Response> {
  const res = await send(cfg, path, { method, headers: { ...headersFor(cfg, kind), ...extra }, body });
  if (!res.ok) {
    const text = await res.text();
    let message = text.slice(0, 300);
    try {
      const j = JSON.parse(text) as { error?: string };
      message = j.error ?? message;
    } catch {
      /* not JSON */
    }
    throw new ApiError(`${method} ${path} -> ${res.status}: ${message}`, res.status);
  }
  return res;
}
const json = async <T>(r: Response) => (await r.json()) as T;

/**
 * The trip's settings (what the checks run under). With the trip's id: the operator route (`GET /api/admin/trips/:id/settings`), which
 * answers the admin token for any trip. Without: the member route, which needs a signed-in member (a token is not one).
 */
export async function getSettings(cfg: ApiConfig, tripId?: string): Promise<unknown> {
  if (tripId) return json(await call(cfg, "admin", "GET", `/api/admin/trips/${encodeURIComponent(tripId)}/settings`));
  return json(await call(cfg, "plan", "GET", "/api/trip/settings"));
}

export interface PlanCheck {
  ok: boolean;
  errors: string[];
  warnings: string[];
  counts: PlanCounts;
}
/** The plan routes (worker/plan/routes.ts) answer a signed-in owner at `/api/plan` and the triage token at `/api/triage/plan`: the same handlers. */
const planBase = (cfg: ApiConfig) => (cfg.as ? "/api/plan" : "/api/triage/plan");
export const planCheck = async (cfg: ApiConfig) => json<PlanCheck>(await call(cfg, "plan", "POST", `${planBase(cfg)}/check`));
/** What the draft is at now: sent back with the upload, which is then refused (409) if anyone changed the draft in between. */
export const draftGeneration = async (cfg: ApiConfig) => (await json<{ generation: string }>(await call(cfg, "plan", "GET", `${planBase(cfg)}/draft`))).generation;
export const planPut = async (cfg: ApiConfig, source: PlanSource, generation: string) => json<{ ok?: boolean }>(await call(cfg, "plan", "PUT", `${planBase(cfg)}/source`, JSON.stringify({ ...source, generation }), { "content-type": "application/json" }));
export const planPublish = async (cfg: ApiConfig) => json<{ version?: number }>(await call(cfg, "plan", "POST", `${planBase(cfg)}/publish`, "{}", { "content-type": "application/json" }));

/** Is the trip's draft plan empty? (Every count of the check is zero.) */
export const draftIsEmpty = (c: PlanCheck) => Object.values(c.counts).every((n) => n === 0);

/** The operator routes (`npm run trip-db`): the trips of the engine, and one trip's table counts. */
export const listTrips = async (cfg: ApiConfig) => (await json<{ trips: { id: string; hostname: string }[] }>(await call(cfg, "admin", "GET", "/api/admin/trips"))).trips;
export const tripStats = async (cfg: ApiConfig, tripId: string) => json<{ tables: Record<string, number>; rows: number }>(await call(cfg, "admin", "GET", `/api/admin/trips/${encodeURIComponent(tripId)}/db/stats`));

/** Item photos (`img/<name>`): which the trip has, and one upload. */
export const imageNames = async (cfg: ApiConfig) => (await json<{ names: string[] }>(await call(cfg, "plan", "GET", "/api/triage/images"))).names;
export const imagePut = async (cfg: ApiConfig, name: string, bytes: Uint8Array) => call(cfg, "plan", "PUT", `/api/triage/images/${name}`, bytes as unknown as BodyInit, { "content-type": "image/webp" });

/** The operator's file routes (worker/admin-files.ts): store one file under a chosen key, and list what the trip holds. */
const filePath = (tripId: string, key: string) => `/api/admin/trips/${encodeURIComponent(tripId)}/files/${key.split("/").map(encodeURIComponent).join("/")}`;
export const filePut = async (cfg: ApiConfig, tripId: string, key: string, bytes: Uint8Array, contentType: string) => call(cfg, "admin", "PUT", filePath(tripId, key), bytes as unknown as BodyInit, { "content-type": contentType });
/** Every key and size under `prefix`, all pages. */
export async function fileList(cfg: ApiConfig, tripId: string, prefix: string): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  let cursor: string | undefined;
  do {
    const q = new URLSearchParams({ prefix, ...(cursor ? { cursor } : {}) });
    const page = await json<{ objects: { key: string; size: number }[]; truncated: boolean; cursor?: string }>(await call(cfg, "admin", "GET", `/api/admin/trips/${encodeURIComponent(tripId)}/files?${q}`));
    for (const o of page.objects) out.set(o.key, o.size);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return out;
}

/** Does a ticket or attachment open? (200 from the file route; the body is not read.) Waits when told to slow down, as the uploads do: a proxy in front of the engine may limit reads too. "not checked": still refused for that after the waits, which says nothing about the ticket. */
export async function attachmentOpens(cfg: ApiConfig, id: string): Promise<"opens" | "does not open" | "not checked"> {
  const res = await send(cfg, `/api/triage/files/${encodeURIComponent(id)}`, { headers: headersFor(cfg, "plan") });
  await res.body?.cancel();
  return res.ok ? "opens" : res.status === 429 ? "not checked" : "does not open";
}
