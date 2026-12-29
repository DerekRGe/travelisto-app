/**
 * The importer's `catalogue` part (roadmap 3.10): the places of an imported plan go into the shared catalogue, and the plan's rows
 * link to them with `catalog_id`.
 *
 *   seed     `seedCatalogueFromSource` says what each row contributes (public facts only, a photo only when its permission is not
 *            `unresolved`); the entries go to `POST /api/triage/catalogue/seed` twenty at a time. The route creates a place or
 *            matches the one already there (same name within 150 m), so a second run, or a second trip with the same place, ends up
 *            on ONE row.
 *   photos   the route keeps a photo's record only when its three sizes are already in the shared store. So the entries go first; the
 *            ones it answers `photos_skipped` for get their files (`img/<file>-<t|m|f>.webp` from --files) put under the shared
 *            prefix and are sent once more. A photo the shared store already has is never uploaded again.
 *   link     `linkSource` sets `catalog_id` on the rows of the plan BEFORE its one whole-plan upload, so the draft is replaced in one
 *            step with the links in it (the plan route is atomic) and a failed run leaves nothing half linked. With the plan not in
 *            this run (`--only catalogue`), `linkDraft` sets the link on the draft's rows one by one instead, never over a row that
 *            already points at another place.
 *
 * The report holds counts and item ids, never a name, a note or an address.
 */
import { existsSync, readFileSync } from "node:fs";
import { MAX_SEED_ENTRIES, type SeedEntry } from "../../src/shared/catalogue";
import type { SeedSkip } from "../../src/shared/plan/catalogue";
import { ITEM_COLLECTIONS, ITEM_KIND, type ItemCollection, type PlanSource, type Row } from "../../src/shared/plan/source";
import { type ApiConfig, ApiError, headersFor } from "./api";
import { localFile } from "./files";

const SIZES = ["t", "m", "f"] as const;

// ---------- what would be seeded ----------

export interface SeedSummary {
  /** Places that would be sent, by kind. */
  kinds: Record<string, number>;
  places: number;
  /** Rows left out, by reason. */
  skipped: Record<string, number>;
  /** Places that carry a photo (its permission is known). */
  withPhoto: number;
  /** Photo records left behind because their permission is still unresolved. */
  unresolvedPhotos: number;
}

export function summarise(source: PlanSource, entries: readonly SeedEntry[], skipped: readonly SeedSkip[]): SeedSummary {
  const kinds: Record<string, number> = {};
  for (const e of entries) kinds[e.place.kind] = (kinds[e.place.kind] ?? 0) + 1;
  const why: Record<string, number> = {};
  for (const s of skipped) why[s.why] = (why[s.why] ?? 0) + 1;
  const sent = new Set(entries.map((e) => e.item_id));
  const unresolvedPhotos = source.images.rows.filter((r) => r.permission === "unresolved" && sent.has(r.id)).length;
  return { kinds, places: entries.length, skipped: why, withPhoto: entries.filter((e) => e.photo).length, unresolvedPhotos };
}

/** The lines `--dry-run` prints: counts and kinds, never content. */
export function describeSeed(s: SeedSummary): string[] {
  const list = (o: Record<string, number>) =>
    Object.entries(o)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, n]) => `${k} ${n}`)
      .join(", ");
  return [
    `Catalogue: ${s.places} place(s) would be created or matched in the shared catalogue${s.places ? ` (${list(s.kinds)})` : ""}`,
    `  ${s.withPhoto} with a photo that may be shown; ${s.unresolvedPhotos} photo(s) left out because their permission is unresolved`,
    ...(Object.keys(s.skipped).length ? [`  rows left out: ${list(s.skipped)}`] : []),
  ];
}

// ---------- linking the plan ----------

/** The plan with `catalog_id` set on every row `ids` names (by item id) that has none. The input is not changed. */
export function linkSource(source: PlanSource, ids: Readonly<Record<string, string>>): { source: PlanSource; linked: number } {
  let linked = 0;
  const items = { ...source.items };
  for (const c of ITEM_COLLECTIONS) {
    const table = source.items[c];
    if (!table.rows.some((r) => ids[r.id] && !r.catalog_id?.trim())) continue;
    const rows = table.rows.map((r) => {
      if (!ids[r.id] || r.catalog_id?.trim()) return r;
      linked++;
      return { ...r, catalog_id: ids[r.id] };
    });
    items[c] = { ...table, columns: table.columns.includes("catalog_id") ? table.columns : [...table.columns, "catalog_id"], rows };
  }
  return { source: { ...source, items }, linked };
}

// ---------- the calls ----------

const base = "/api/triage/catalogue";

async function call(cfg: ApiConfig, method: string, path: string, body?: BodyInit, extra: Record<string, string> = {}): Promise<Response> {
  const res = await cfg.fetch(cfg.base + path, { method, headers: { ...headersFor(cfg, "plan"), ...extra }, body });
  if (!res.ok) {
    const text = await res.text();
    let message = text.slice(0, 300);
    try {
      message = (JSON.parse(text) as { error?: string }).error ?? message;
    } catch {
      /* not JSON */
    }
    throw new ApiError(`${method} ${path} -> ${res.status}: ${message}`, res.status);
  }
  return res;
}

interface SeedAnswer {
  ids: Record<string, string>;
  created: number;
  matched: number;
  photos_skipped: string[];
}
const postSeed = async (cfg: ApiConfig, entries: SeedEntry[]) => (await (await call(cfg, "POST", `${base}/seed`, JSON.stringify({ entries }), { "content-type": "application/json" })).json()) as SeedAnswer;
const putPhoto = (cfg: ApiConfig, name: string, bytes: Uint8Array) => call(cfg, "PUT", `${base}/photos/${name}`, bytes as unknown as BodyInit, { "content-type": "image/webp" });
const getPlace = async (cfg: ApiConfig, id: string) => ((await (await call(cfg, "GET", `${base}/places/${id}`)).json()) as { place: Record<string, unknown> }).place;

// ---------- seeding ----------

export interface SeedReport {
  created: number;
  matched: number;
  /** item id -> catalogue id, for every place that was created or matched. */
  ids: Record<string, string>;
  photosUploaded: number;
  /** `item id: why`, for a photo that was left out. */
  photosSkipped: string[];
  /** Item ids whose matched place does not say what the row says: the catalogue's version is what will be shown. */
  differs: string[];
}

const photoFiles = (e: SeedEntry) => SIZES.map((s) => `img/${e.photo?.file}-${s}.webp`);

/** Send the entries twenty at a time, put the photo files the shared store lacks, and report. */
export async function seedCatalogue(cfg: ApiConfig, entries: readonly SeedEntry[], filesDir?: string): Promise<SeedReport> {
  const report: SeedReport = { created: 0, matched: 0, ids: {}, photosUploaded: 0, photosSkipped: [], differs: [] };
  const byId = new Map(entries.map((e) => [e.item_id, e]));
  const lacking: SeedEntry[] = [];
  for (let i = 0; i < entries.length; i += MAX_SEED_ENTRIES) {
    const answer = await postSeed(cfg, entries.slice(i, i + MAX_SEED_ENTRIES) as SeedEntry[]);
    report.created += answer.created;
    report.matched += answer.matched;
    Object.assign(report.ids, answer.ids);
    for (const id of answer.photos_skipped) lacking.push(byId.get(id) as SeedEntry);
  }

  // The photos the shared store did not have: put their three sizes, then send those entries once more (the places are matched now).
  const retry: SeedEntry[] = [];
  const uploaded = new Set<string>();
  for (const e of lacking) {
    const files = photoFiles(e).map((k) => (filesDir ? localFile(filesDir, k) : null));
    if (!filesDir) report.photosSkipped.push(`${e.item_id}: no --files folder to take the photo from`);
    else if (files.some((f) => !f || !existsSync(f))) report.photosSkipped.push(`${e.item_id}: its photo is not in ${filesDir}`);
    else {
      if (!uploaded.has(e.photo?.file ?? "")) {
        for (const [k, f] of photoFiles(e).map((k, n) => [k, files[n] as string] as const)) await putPhoto(cfg, k.slice("img/".length), readFileSync(f));
        uploaded.add(e.photo?.file ?? "");
        report.photosUploaded++;
      }
      retry.push(e);
    }
  }
  for (let i = 0; i < retry.length; i += MAX_SEED_ENTRIES) {
    const answer = await postSeed(cfg, retry.slice(i, i + MAX_SEED_ENTRIES));
    for (const id of answer.photos_skipped) report.photosSkipped.push(`${id}: the shared store did not take the photo`);
  }

  // A place that was already there may be spelled or placed a little differently from this row; the catalogue's version is what the plan will show.
  if (report.matched > 0) {
    for (const id of new Set(Object.values(report.ids))) {
      const place = await getPlace(cfg, id);
      for (const e of entries.filter((x) => report.ids[x.item_id] === id)) {
        const p = e.place as Record<string, unknown>;
        if (["name_en", "name_local", "address_local", "lat", "lng"].some((k) => (p[k] ?? null) !== (place[k] ?? null))) report.differs.push(e.item_id);
      }
    }
  }
  return report;
}

// ---------- linking the draft rows (the plan is not part of this run) ----------

const planBase = (cfg: ApiConfig) => (cfg.as ? "/api/plan" : "/api/triage/plan");

export interface LinkReport {
  linked: number;
  /** Rows that already point at a place: left alone. */
  alreadyLinked: number;
  /** `item id: why`. */
  problems: string[];
}

/** Set `catalog_id` on the draft's rows, one write each (a row changed by someone meanwhile is reported, never overwritten). */
export async function linkDraft(cfg: ApiConfig, ids: Readonly<Record<string, string>>): Promise<LinkReport> {
  const draft = (await (await call(cfg, "GET", `${planBase(cfg)}/draft`)).json()) as { source: PlanSource; stamps?: { items?: Record<string, string> } };
  const out: LinkReport = { linked: 0, alreadyLinked: 0, problems: [] };
  for (const c of ITEM_COLLECTIONS) {
    for (const row of draft.source.items[c].rows as Row[]) {
      const catalogId = ids[row.id];
      if (!catalogId) continue;
      if (row.catalog_id?.trim()) {
        out.alreadyLinked++;
        continue;
      }
      try {
        const base = draft.stamps?.items?.[row.id];
        await call(cfg, "PUT", `${planBase(cfg)}/items/${encodeURIComponent(row.id)}`, JSON.stringify({ kind: ITEM_KIND[c as ItemCollection], data: { ...row, catalog_id: catalogId }, ...(base ? { base } : {}) }), { "content-type": "application/json" });
        out.linked++;
      } catch (e) {
        out.problems.push(`${row.id}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }
  const known = new Set(ITEM_COLLECTIONS.flatMap((c) => draft.source.items[c].rows.map((r) => r.id)));
  for (const id of Object.keys(ids)) if (!known.has(id)) out.problems.push(`${id}: not a row of the trip's draft`);
  return out;
}
