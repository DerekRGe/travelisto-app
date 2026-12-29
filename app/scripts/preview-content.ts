/**
 * What the local preview (`npm run preview:local`, roadmap O.1) puts into each fixture trip so every page has something to show:
 * an idea waiting for triage, a booking, a journal post and a document, as the trip's `preview.json` lists them. They go in through the Trip API as the sample accounts
 * (src/test/seed-people.ts), the same path a person's write takes, so they are checked like any other write. The plan itself
 * (a proposal waiting on the group, a decided option, a photo with its credit) comes from the fixture plan folder.
 *
 * Every row is made up and names no real person. Each write carries an idempotency key or id fixed by its content, so running the
 * preview again adds nothing twice.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { request } from "node:http";
import path from "node:path";
import { z } from "zod";
import type { PlanSource } from "../src/shared/plan/source";
import { documentAddQuery } from "../src/shared/trip-documents";
import { FIXTURE_ROOT } from "./content-root";

export interface SeedStep {
  /** What the step makes, for the line the preview prints. */
  label: string;
  /** The sample account the write is made as. */
  as: string;
  method: "POST";
  path: string;
  json?: unknown;
  raw?: Uint8Array;
  contentType?: string;
  /**
   * Skips the write when this answers true. For the routes that make a new row each time (an idea, a document): the booking and the
   * journal post carry a key or an id of their own, so a second run finds them there already.
   */
  alreadyThere?: { path: string; has: (json: unknown) => boolean };
}

const DOC_TITLE = "Sample trip guide";

const account = z.string().email();
/**
 * A fixture trip's `preview.json` (fixtures/trips/README.md): the rows the preview writes through the Trip API, each as a sample account. Every
 * part is optional, so a trip shape that has no booking or no journal yet simply leaves it out.
 */
export const PreviewSamplesSchema = z
  .object({
    idea: z.object({ as: account, title: z.string().min(1).max(200), body: z.string().max(2000) }).strict().optional(),
    booking: z
      .object({ as: account, target_id: z.string().min(1), provider: z.string().min(1), confirmation_ref: z.string().min(1), cost: z.number().positive(), currency: z.string().length(3), paid_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) })
      .strict()
      .optional(),
    journal: z.object({ as: account, body: z.string().min(1).max(2000) }).strict().optional(),
    document: z.object({ as: account }).strict().optional(),
  })
  .strict();
export type PreviewSamples = z.infer<typeof PreviewSamplesSchema>;

/** A trip folder's `preview.json`, checked; none at all when the folder has no such file. */
export function readPreviewSamples(root: string): PreviewSamples {
  const file = path.join(root, "preview.json");
  return existsSync(file) ? PreviewSamplesSchema.parse(JSON.parse(readFileSync(file, "utf8"))) : {};
}

/** The first of the sample guide PDFs the browser journeys use (scripts/fixture-documents.ts), or a tiny PDF when the file is not there. */
export function samplePdf(repoRoot: string): Uint8Array {
  try {
    return readFileSync(path.join(repoRoot, "fixtures", "documents", "sample-guide.en.pdf"));
  } catch {
    return new TextEncoder().encode("%PDF-1.7\n% a sample guide\n%%EOF\n");
  }
}

/** The writes, in order. `day` is a date inside the trip, and `titles` is one title per language the trip has. `samples`: the trip's preview.json (the primary fixture trip's when left out). */
export function previewSteps(opts: { day: string; languages: readonly string[]; pdf: Uint8Array; samples?: PreviewSamples }): SeedStep[] {
  const samples = opts.samples ?? readPreviewSamples(FIXTURE_ROOT);
  const titles = Object.fromEntries(opts.languages.map((l) => [l, l === "en" ? DOC_TITLE : "Guía de ejemplo del viaje"]));
  const steps: SeedStep[] = [];
  const { idea, booking, journal, document } = samples;
  if (idea)
    steps.push({
      label: "an idea waiting for triage",
      as: idea.as,
      method: "POST",
      path: "/api/backlog",
      json: { type: "idea", title: idea.title, body: idea.body },
      alreadyThere: { path: "/api/state", has: (j) => ((j as { backlog?: { title: string }[] }).backlog ?? []).some((b) => b.title === idea.title) },
    });
  if (booking) {
    const { as, ...fields } = booking;
    // The key names the sample itself (its target and fields), not a fixed word: a preview made before the sample changed holds another booking under the old key, and the same key for different content is a 409.
    const client_key = `preview-booking-${createHash("sha256").update(JSON.stringify(fields)).digest("hex").slice(0, 16)}`;
    steps.push({ label: "a booking", as, method: "POST", path: "/api/bookings", json: { ...fields, client_key } });
  }
  if (journal)
    steps.push({
      label: "a journal post",
      as: journal.as,
      method: "POST",
      path: "/api/journal",
      json: { id: "preview-post-0001", trip_date: opts.day, kind: null, body: journal.body, travelers_only: false },
    });
  if (document)
    steps.push({
      label: "a document",
      as: document.as,
      method: "POST",
      path: `/api/trip/documents?${documentAddQuery({ lang: "en", titles })}`,
      raw: opts.pdf,
      contentType: "application/pdf",
      alreadyThere: { path: "/api/trip/documents", has: (j) => ((j as { documents?: { languages: { title: string }[] }[] }).documents ?? []).some((d) => d.languages.some((l) => l.title === DOC_TITLE)) },
    });
  return steps;
}

/** Makes each write against the running preview. A refusal is returned, not thrown: the preview still starts without it. A failed lookup is thrown (see below). */
export async function runSteps(base: string, steps: readonly SeedStep[], fetchFn: typeof fetch = fetch): Promise<{ label: string; status: number }[]> {
  const out: { label: string; status: number }[] = [];
  for (const s of steps) {
    const headers: Record<string, string> = { "x-dev-user": s.as };
    if (s.alreadyThere) {
      // These routes make a new row every time, so a lookup that fails must stop the run: writing anyway could add it a second time.
      let found: boolean;
      try {
        const read = await fetchFn(new URL(s.alreadyThere.path, base), { headers: { "x-dev-user": s.as } });
        if (!read.ok) throw new Error(`answered ${read.status}`);
        found = s.alreadyThere.has(await read.json());
      } catch (e) {
        throw new Error(`The preview could not check whether ${s.label} is already there (${e instanceof Error ? e.message : "no answer"}), so it added nothing more. Run it again.`);
      }
      if (found) {
        out.push({ label: s.label, status: 200 });
        continue;
      }
    }
    if (s.json !== undefined) headers["content-type"] = "application/json";
    if (s.contentType) headers["content-type"] = s.contentType;
    const res = await fetchFn(new URL(s.path, base), { method: s.method, headers, body: s.json !== undefined ? JSON.stringify(s.json) : (s.raw as BodyInit | undefined) });
    out.push({ label: s.label, status: res.status });
  }
  return out;
}

/**
 * A `fetch` that reaches the preview's server on this machine (127.0.0.1) whatever hostname the URL names, and sends that hostname as the
 * Host header, which is how the Worker picks the trip. Browsers resolve `*.localhost` to this machine; Node's resolver need not, so the
 * preview's own writes to another fixture trip go through here.
 */
export function loopbackFetch(port: number): typeof fetch {
  return (async (input: URL | string, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const raw = init.body;
    const body = raw === undefined || raw === null ? undefined : typeof raw === "string" ? Buffer.from(raw) : Buffer.from(raw as Uint8Array);
    const headers: Record<string, string> = { ...(init.headers as Record<string, string> | undefined), host: url.host };
    if (body) headers["content-length"] = String(body.length);
    return await new Promise<Response>((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port, method: init.method ?? "GET", path: `${url.pathname}${url.search}`, headers }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          const status = res.statusCode ?? 500;
          const out = new Headers();
          for (const [k, v] of Object.entries(res.headers)) if (typeof v === "string") out.set(k, v);
          resolve(new Response(status === 204 || status === 304 ? null : Buffer.concat(chunks), { status, headers: out }));
        });
        res.on("error", reject);
      });
      req.on("error", reject);
      if (body) req.write(body);
      req.end();
    });
  }) as typeof fetch;
}

/** What a refused call said, for the error that stops the preview: the Worker's `error`, or its first problem, or just the status. */
async function refusal(res: Response): Promise<string> {
  const text = await res.text();
  try {
    const j = JSON.parse(text) as { error?: string; problems?: unknown[] };
    if (j.error) return j.error;
    if (j.problems?.length) return String(j.problems[0]);
  } catch {
    // not JSON: the status alone
  }
  return text.slice(0, 200) || `status ${res.status}`;
}

/**
 * A fixture trip's plan, put into its own database through the Trip API as its owner and published, as a real trip's plan is (the primary
 * trip instead serves the plan the preview built). Answers each call's status.
 *
 * Only a trip with no published plan yet is seeded (its first start): on a restart its draft, which the person may have been editing, is kept.
 * `reset` puts the fixture's plan back (`npm run preview:local -- --reset`). The replacement carries the draft's generation as it was read, so
 * an edit made while the preview starts is not overwritten (the Worker answers 409 and this throws).
 *
 * A call the Worker refuses throws, with what it said: a trip whose plan is not in is not a trip the preview can serve.
 */
export async function publishPlan(base: string, owner: string, source: PlanSource, fetchFn: typeof fetch = fetch, opts: { reset?: boolean } = {}): Promise<{ label: string; status: number }[]> {
  const headers = { "x-dev-user": owner, "content-type": "application/json" };
  const where = new URL(base).hostname;
  const fail = async (what: string, res: Response) => {
    throw new Error(`The preview stopped: ${what} for ${where} (${res.status}): ${await refusal(res)}`);
  };
  const read = await fetchFn(new URL("/api/plan/draft", base), { headers: { "x-dev-user": owner } });
  if (!read.ok) return fail("its plan could not be read", read);
  const draft = (await read.json()) as { version: number | null; generation: string };
  if (draft.version !== null && !opts.reset) return [{ label: "the plan, kept as it is", status: 200 }];
  const put = await fetchFn(new URL("/api/plan/source", base), { method: "PUT", headers, body: JSON.stringify({ ...source, generation: draft.generation }) });
  if (!put.ok) return fail("its plan was refused", put);
  await put.text();
  const published = await fetchFn(new URL("/api/plan/publish", base), { method: "POST", headers, body: "{}" });
  if (!published.ok) return fail("its plan could not be published", published);
  await published.text();
  return [{ label: "the plan, published", status: published.status }];
}
