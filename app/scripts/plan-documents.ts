/**
 * `npm run plan -- documents` (roadmap F.3): the trip's documents (PDFs prepared for the travelers) from the command line, through the
 * same routes the app uses (worker/documents.ts; the shapes and the query builder are src/shared/trip-documents.ts). Nothing here
 * decides what the server decides; the file checks that run first (PDF by its first bytes, 15 MB) use the shared helpers so a dry run
 * reports what the server would refuse.
 *
 *   plan documents list                                          each document: id, who it is for, topic, and a title and file per language
 *   plan documents add <file.pdf> --lang <code> --title <code>=<text> [--title <code>=<text> …] [--for <account id> …] [--topic <topic>] [--yes]
 *                                                                a new document with its first file; a title for EVERY language of the trip
 *   plan documents replace <id> <code> <file.pdf> [--title <text>] [--note <text>] [--yes]
 *                                                                a newer version of one language's file, or that language's first file
 *                                                                (--title is needed when the document has no title in that language yet)
 *                                                                (--note says what changed, up to 140 characters, and readers see it. It is sent
 *                                                                after the file, in a body. Each replacement clears it, so give it again with
 *                                                                the other language's file)
 *   plan documents remove <id> [--yes]                           take a document off the list (owners; the server keeps its row)
 *   plan documents add-folder <dir> [--titles <file>] [--for <account id> …] [--topic <topic>] [--resume <code>] [--yes]
 *                                                                every document of a folder with one sub-folder per language
 *
 * add-folder: `<dir>/en/`, `<dir>/es-MX/` …, named by language code; only the trip's own languages (read from the trip's settings) are
 * accepted. A file in one language pairs with the file of the other languages that has the same leading number (`01-packing.pdf`,
 * `1_equipaje.pdf`), else the same name (`packing.pdf`, case and `-`/`_`/space ignored). A file in one language only is a document with
 * one file. Two files of one language that pair with the same file are refused, naming both. Only `.pdf` files are read.
 * Titles come from `<dir>/titles.json` (or `--titles <file>`), keyed by the pairing key and then by language code:
 *
 *   { "1": { "en": "Packing guide", "es-MX": "Guía de equipaje" }, "airport": { "en": "At the airport", "es-MX": "En el aeropuerto" } }
 *
 * The key is the leading number without its zeros (`"01"` and `"1"` are the same key) or, with no number, the name in lower case.
 * A title that is missing is asked for when the terminal is interactive; otherwise the command refuses and says which. Every document
 * needs a title (1 to 80 characters) in each of the trip's languages, even when it has a file in one language only.
 *
 * Nothing is uploaded without `--yes`: without it a command prints what it would do and stops (exit 0). With it, every file is checked
 * first, and one that fails stops the command before the first upload. A two-language document is one POST (its first file, in the
 * first of the trip's languages that has one) and one PUT for each other file. Every write carries an `x-idempotency-key`.
 * A confirmed folder import prints a resume code. Within 60 days, use it with the same account, arguments and input files
 * to continue an interrupted run with the original operation keys.
 *
 * Who: these routes are for a member of the trip (a token is not one). `TRIP_SESSION_COOKIE` is the signed-in browser's session cookie
 * (the whole `name=value` pair), or `--as <email>` against a local Worker; `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET` are added
 * when Access sits in front.
 */
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { LANGS, isLang, type Lang } from "../src/shared/languages";
import {
  DOCUMENT_MAX_BYTES,
  DOCUMENT_TYPE,
  DocumentAudienceSchema,
  DocumentNoteSchema,
  DocumentTitleSchema,
  DocumentTopicSchema,
  EVERY_TRAVELER,
  documentAddQuery,
  looksLikePdf,
  missingTitles,
  type DocumentAudience,
  type DocumentList,
  type DocumentTitles,
  type DocumentTopic,
  type TripDocument,
} from "../src/shared/trip-documents";
import { type ApiConfig, ApiError } from "./import/api";

/** What plan.ts hands in: its own `UsageError` (so one class is caught at the entry point), its output, and the terminal if there is one. */
export interface DocumentsEnv {
  UsageError: new (message: string) => Error;
  out: (line: string) => void;
  /** Ask a question at an interactive terminal; absent when there is none. */
  ask?: (question: string) => Promise<string>;
}

// ---------- the pairing (pure, so a test can run it on a made-up folder) ----------

/** The key a file pairs by: its leading number without zeros (`n:1`), else its name as lower-case words (`s:packing-guide`). */
export function pairingKey(fileName: string): string {
  const stem = fileName.replace(/\.pdf$/i, "").trim();
  const num = stem.match(/^(\d+)(?=$|[\s._-])/);
  if (num) return `n:${Number(num[1])}`;
  return `s:${stem.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "")}`;
}
/** The same key from the one a person writes in titles.json: `1`, `01` or a name. */
export const titleKeyOf = (written: string): string => (/^\d+$/.test(written.trim()) ? `n:${Number(written.trim())}` : pairingKey(`${written.trim()}.pdf`));
/** What a key reads as in a message: the number or the name. */
export const keyLabel = (key: string): string => key.slice(2);

export interface PairedDocument {
  key: string;
  /** The file of each language it has one in (a path). */
  files: Partial<Record<Lang, string>>;
}

/**
 * Pair files across languages. `byLang` is each language's file names (not paths). Two candidates for one key in one language throw the
 * message naming both. Documents come back in order: numbered ones by number, then the named ones by name.
 */
export function pairFiles(byLang: Partial<Record<Lang, string[]>>): PairedDocument[] {
  const docs = new Map<string, PairedDocument>();
  for (const lang of LANGS) {
    for (const name of byLang[lang] ?? []) {
      const key = pairingKey(name);
      const doc = docs.get(key) ?? { key, files: {} };
      const taken = doc.files[lang];
      if (taken) throw new Error(`${lang}/${taken} and ${lang}/${name} both pair as "${keyLabel(key)}" in ${lang}: rename or remove one so each language has one file for it`);
      doc.files[lang] = name;
      docs.set(key, doc);
    }
  }
  const num = (k: string) => (k.startsWith("n:") ? Number(k.slice(2)) : Infinity);
  return [...docs.values()].sort((a, b) => num(a.key) - num(b.key) || a.key.localeCompare(b.key));
}

// ---------- local checks, with the shared helpers ----------

/** Why the server would refuse these bytes, in words, or null. */
export function fileProblem(bytes: Uint8Array): string | null {
  if (bytes.byteLength === 0) return "is empty";
  if (bytes.byteLength > DOCUMENT_MAX_BYTES) return `is ${bytes.byteLength} bytes; the limit is ${DOCUMENT_MAX_BYTES} bytes (${DOCUMENT_MAX_BYTES / 1024 / 1024} MB)`;
  if (!looksLikePdf(bytes)) return "is not a PDF (a PDF starts with %PDF-)";
  return null;
}

// ---------- the plan of work ----------

interface Upload {
  lang: Lang;
  file: string;
  bytes: Uint8Array;
}
/** One document to add: its titles (every trip language), its files in the order they are sent, who it is for. */
interface NewDocument {
  label: string;
  titles: DocumentTitles;
  uploads: Upload[];
}

const sha256 = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");
// The Worker keeps operation receipts for 60 days (worker/idempotency.ts).
const RESUME_WINDOW_MS = 60 * 24 * 60 * 60 * 1_000;
const RESUME_CODE = /^(\d{13})\.([a-f0-9-]{36})\.([a-f0-9]{64})$/;

function retryDelay(value: string | null): number {
  const header = value?.trim() ?? "";
  if (/^\d+$/.test(header)) return Number(header) * 1_000;
  const at = Date.parse(header);
  return Number.isNaN(at) ? 60_000 : Math.max(0, at - Date.now());
}

const audienceWords = (a: DocumentAudience) => (a.kind === "travelers" ? "every traveler" : `named: ${a.ids.join(", ")}`);

// ---------- the command ----------

interface Flags {
  positional: string[];
  values: Record<string, string[]>;
  yes: boolean;
}
const VALUE_FLAGS = new Set(["lang", "title", "note", "for", "topic", "titles", "resume", "as"]);
function parseFlags(args: string[], Usage: DocumentsEnv["UsageError"]): Flags {
  const f: Flags = { positional: [], values: {}, yes: false };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--yes") f.yes = true;
    else if (a.startsWith("--")) {
      const name = a.slice(2);
      if (!VALUE_FLAGS.has(name)) throw new Usage(`unknown option ${a}`);
      const v = args[++i];
      if (v === undefined || v.startsWith("--")) throw new Usage(`${a} needs a value`);
      (f.values[name] ??= []).push(v);
    } else f.positional.push(a);
  }
  return f;
}

const USAGE =
  "usage: plan documents list | add <file.pdf> --lang <code> --title <code>=<text> … [--for <id> …] [--topic <topic>] [--yes] | replace <id> <code> <file.pdf> [--title <text>] [--note <text>] [--yes] | remove <id> [--yes] | add-folder <dir> [--titles <file>] [--for <id> …] [--topic <topic>] [--resume <code>] [--yes]";

export async function documents(args: string[], cfg: ApiConfig, env: DocumentsEnv): Promise<number> {
  const Usage = env.UsageError;
  const { out } = env;
  const [sub, ...rest] = args;
  if (!sub) throw new Usage(USAGE);
  const flags = parseFlags(rest, Usage);
  const as = flags.values.as?.[0] ?? cfg.as;
  const conn: ApiConfig = { ...cfg, ...(as ? { as } : {}) };
  const one = (name: string) => flags.values[name]?.[0];
  const resume = one("resume");
  if (one("note") !== undefined && sub !== "replace") throw new Usage("--note is only for replace");
  if (resume !== undefined && sub !== "add-folder") throw new Usage("--resume is only for add-folder");

  // ---- who and how: the member routes take a session, never a token ----
  const headers = (extra: Record<string, string> = {}): Record<string, string> => {
    const h: Record<string, string> = { ...extra };
    if (conn.as) h["x-dev-user"] = conn.as;
    else if (conn.env.TRIP_SESSION_COOKIE) h.cookie = conn.env.TRIP_SESSION_COOKIE;
    else throw new ApiError("Documents belong to a member of the trip. Set TRIP_SESSION_COOKIE to the signed-in browser's session cookie (name=value), or use --as <email> against a local Worker.");
    if (conn.env.CF_ACCESS_CLIENT_ID && conn.env.CF_ACCESS_CLIENT_SECRET) {
      h["CF-Access-Client-Id"] = conn.env.CF_ACCESS_CLIENT_ID;
      h["CF-Access-Client-Secret"] = conn.env.CF_ACCESS_CLIENT_SECRET;
    }
    return h;
  };
  async function call<T>(method: string, route: string, init: { query?: URLSearchParams; body?: Uint8Array; json?: unknown; operationKey?: string } = {}): Promise<T> {
    const write = method !== "GET";
    const url = `${conn.base}/api/trip/documents${route}${init.query?.size ? `?${init.query}` : ""}`;
    const request: RequestInit = {
      method,
      headers: headers({
        ...(init.body ? { "content-type": DOCUMENT_TYPE } : {}),
        ...(init.json ? { "content-type": "application/json" } : {}),
        ...(write ? { "x-idempotency-key": init.operationKey ?? randomUUID() } : {}),
      }),
      body: init.json ? JSON.stringify(init.json) : (init.body as BodyInit | undefined),
    };
    let res = await conn.fetch(url, request);
    // Folder imports can exceed the per-account upload window. Give each write two retries with the same key.
    for (let retries = 0; init.operationKey && res.status === 429 && retries < 2; retries++) {
      const delay = retryDelay(res.headers.get("retry-after"));
      // Node treats a delay beyond its timer range as one millisecond.
      if (delay > 2_147_483_647) break;
      await res.body?.cancel();
      out(`upload rate limit reached, retrying in ${Math.ceil(delay / 1000)}s`);
      await new Promise<void>((resolve) => setTimeout(resolve, delay));
      res = await conn.fetch(url, request);
    }
    const text = await res.text();
    if (!res.ok) {
      let detail = text.slice(0, 300);
      try {
        const j = JSON.parse(text) as { error?: string; code?: string };
        detail = `${j.error ?? detail}${j.code ? ` (${j.code})` : ""}`;
      } catch {
        /* not JSON */
      }
      throw new ApiError(`not saved (HTTP ${res.status}): ${detail}`, res.status);
    }
    return (text ? JSON.parse(text) : {}) as T;
  }
  const list = async () => (await call<DocumentList>("GET", "")).documents;
  async function readTrip<T>(route: string): Promise<T> {
    const res = await conn.fetch(`${conn.base}${route}`, { headers: headers() });
    if (!res.ok) throw new ApiError(`GET ${route} -> ${res.status}`, res.status);
    return (await res.json()) as T;
  }
  const tripLanguages = async (): Promise<Lang[]> => {
    const { languages: langs } = await readTrip<{ languages?: unknown[] }>("/api/trip/settings");
    const out = (Array.isArray(langs) ? langs : []).filter(isLang);
    return out.length ? out : ["en"];
  };

  // ---- shared parts of the writes ----
  const readFileChecked = (file: string, shown = file): Uint8Array => {
    let bytes: Uint8Array;
    try {
      bytes = fs.readFileSync(file);
    } catch {
      throw new Usage(`cannot read ${shown}`);
    }
    return bytes;
  };
  const audience = (): DocumentAudience => {
    const ids = flags.values.for;
    if (!ids?.length) return EVERY_TRAVELER;
    const r = DocumentAudienceSchema.safeParse({ kind: "named", ids });
    if (!r.success) throw new Usage(`--for: ${r.error.issues.map((i) => i.message).join("; ")} (account ids, once each)`);
    return r.data as DocumentAudience;
  };
  const topic = (): DocumentTopic => {
    const r = DocumentTopicSchema.safeParse(one("topic") ?? null);
    if (!r.success) throw new Usage(`--topic: not a Prepare topic (${r.error.issues[0]?.message ?? "unknown"})`);
    return r.data;
  };
  const checkTitle = (lang: string, text: string, where: string): string => {
    const r = DocumentTitleSchema.safeParse(text);
    if (!r.success) throw new Usage(`${where}: the ${lang} title must be 1 to 80 characters with no angle brackets`);
    return r.data;
  };
  const size = (u: Upload) => `${u.bytes.byteLength} bytes`;
  const describe = (d: NewDocument, forWhom: DocumentAudience, t: DocumentTopic, languages: Lang[]) => {
    const lines = [`${d.label} (for ${audienceWords(forWhom)}${t ? `, topic ${t}` : ""})`];
    for (const l of languages) {
      const u = d.uploads.find((x) => x.lang === l);
      lines.push(`    ${l}: "${d.titles[l]}"  ${u ? `<- ${u.file} (${size(u)})` : "(no file)"}`);
    }
    return lines.join("\n");
  };
  /** Check every file, say what is wrong with each, and (with --yes) refuse before anything is sent. */
  const problems = (docs: NewDocument[]): string[] =>
    docs.flatMap((d) => d.uploads.flatMap((u) => ((p) => (p ? [`${u.file} ${p}`] : []))(fileProblem(u.bytes))));
  /** One new document: the POST for its first file, then a PUT for each other. */
  const send = async (d: NewDocument, forWhom: DocumentAudience, t: DocumentTopic, importCode?: string) => {
    const [first, ...others] = d.uploads;
    const key = (lang: Lang) => (importCode ? sha256(`${importCode}:${d.label}:${lang}`) : undefined);
    const made = await call<TripDocument>("POST", "", { query: documentAddQuery({ lang: first.lang, titles: d.titles, audience: forWhom, topic: t }), body: first.bytes, operationKey: key(first.lang) });
    for (const u of others) {
      try {
        await call<TripDocument>("PUT", `/${encodeURIComponent(made.id)}/files/${u.lang}`, { body: u.bytes, operationKey: key(u.lang) });
      } catch (e) {
        out(`${d.label} (${made.id}): could not confirm the ${u.lang} upload`);
        throw e;
      }
    }
    out(`added ${made.id}: ${d.uploads.map((u) => `${u.lang} (${size(u)})`).join(", ")}`);
  };
  /** The dry run's end, or the checked go-ahead: true when the caller may upload. */
  const gate = (docs: NewDocument[], noun: string): boolean => {
    const bad = problems(docs);
    for (const b of bad) out(`refused locally: ${b}`);
    if (bad.length) {
      out(`nothing was uploaded: fix ${bad.length === 1 ? "that file" : "those files"} first`);
      throw new ApiError("a file would be refused");
    }
    if (!flags.yes) {
      out(`dry run: nothing was uploaded. Add --yes to upload ${noun}.`);
      return false;
    }
    return true;
  };

  switch (sub) {
    case "list": {
      const docs = await list();
      if (!docs.length) out("no documents");
      for (const d of docs)
        out(`${d.id}\t${audienceWords(d.audience)}\t${d.topic ?? "-"}\t${d.languages.map((l) => `${l.lang}: "${l.title}" ${l.file ? `(v${l.file.version}, ${l.file.size} bytes)` : "(no file)"}`).join(" | ")}`);
      return 0;
    }

    case "add": {
      const [file] = flags.positional;
      const lang = one("lang");
      if (!file || !lang || !isLang(lang) || flags.positional.length !== 1) throw new Usage(USAGE);
      const languages = await tripLanguages();
      if (!languages.includes(lang)) throw new Usage(`--lang ${lang}: the trip's languages are ${languages.join(", ")}`);
      const titles: DocumentTitles = {};
      for (const t of flags.values.title ?? []) {
        const eq = t.indexOf("=");
        const l = t.slice(0, eq);
        if (eq < 1 || !isLang(l)) throw new Usage(`--title expects <code>=<text>, got "${t}"`);
        if (!languages.includes(l)) throw new Usage(`--title ${l}=…: the trip's languages are ${languages.join(", ")}`);
        titles[l] = checkTitle(l, t.slice(eq + 1), "--title");
      }
      const lacking = missingTitles(titles, languages);
      if (lacking.length) throw new Usage(`a document needs a title in every language of the trip: add --title ${lacking.map((l) => `${l}=<text>`).join(" --title ")}`);
      const forWhom = audience();
      const t = topic();
      const doc: NewDocument = { label: path.basename(file), titles, uploads: [{ lang, file, bytes: readFileChecked(file) }] };
      out(`would add 1 document:`);
      out(describe(doc, forWhom, t, languages));
      if (!gate([doc], "it")) return 0;
      await send(doc, forWhom, t);
      return 0;
    }

    case "replace": {
      const [id, lang, file] = flags.positional;
      if (!id || !lang || !file || flags.positional.length !== 3) throw new Usage(USAGE);
      if (!isLang(lang)) throw new Usage(`${lang} is not a language code (${LANGS.join(", ")})`);
      const languages = await tripLanguages();
      if (!languages.includes(lang)) throw new Usage(`${lang}: the trip's languages are ${languages.join(", ")}`);
      const doc = (await list()).find((d) => d.id === id);
      if (!doc) throw new Usage(`no document ${id} (plan documents list)`);
      const row = doc.languages.find((l) => l.lang === lang);
      const title = one("title") === undefined ? undefined : checkTitle(lang, one("title")!, "--title");
      if (!row && title === undefined) throw new Usage(`${id} has no ${lang} title yet: add --title <text>`);
      const said = DocumentNoteSchema.safeParse(one("note") ?? "");
      if (!said.success) throw new Usage("--note: one line of up to 140 characters");
      const note = said.data;
      const upload: Upload = { lang, file, bytes: readFileChecked(file) };
      out(`would ${row?.file ? `replace the ${lang} file of` : `add a ${lang} file to`} ${id} ("${title ?? row?.title}"): ${file} (${size(upload)})${row?.file ? `, now version ${row.file.version}, ${row.file.size} bytes` : ""}`);
      if (note) out(`    what changed: "${note}"`);
      if (!gate([{ label: id, titles: {}, uploads: [upload] }], "it")) return 0;
      const q = new URLSearchParams();
      if (title !== undefined) q.set("title", title);
      const done = await call<TripDocument>("PUT", `/${encodeURIComponent(id)}/files/${lang}`, { query: q, body: upload.bytes });
      out(`${id}: ${lang} is now version ${done.languages.find((l) => l.lang === lang)?.file?.version ?? "?"}`);
      if (note) {
        try {
          await call<TripDocument>("PATCH", `/${encodeURIComponent(id)}`, { json: { changeNote: note } });
        } catch (e) {
          out(`${id}: the file is stored, but what changed was not saved (running this again uploads the file again)`);
          throw e;
        }
      }
      return 0;
    }

    case "remove": {
      const [id] = flags.positional;
      if (!id || flags.positional.length !== 1) throw new Usage(USAGE);
      const doc = (await list()).find((d) => d.id === id);
      if (!doc) throw new Usage(`no document ${id} (plan documents list)`);
      out(`would remove ${id}: ${doc.languages.map((l) => `${l.lang} "${l.title}"`).join(", ")}`);
      if (!flags.yes) {
        out("dry run: nothing was removed. Add --yes to remove it.");
        return 0;
      }
      await call("DELETE", `/${encodeURIComponent(id)}`);
      out(`removed ${id}`);
      return 0;
    }

    case "add-folder": {
      const [dir] = flags.positional;
      if (!dir || flags.positional.length !== 1) throw new Usage(USAGE);
      if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Usage(`${dir} is not a folder`);
      const languages = await tripLanguages();
      const entries = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => !e.name.startsWith("."));
      const strange = entries.filter((e) => e.isDirectory() && !languages.includes(e.name as Lang)).map((e) => e.name);
      if (strange.length) throw new Usage(`${strange.map((s) => `${dir}/${s}`).join(", ")}: not one of the trip's languages (${languages.join(", ")}); name each sub-folder by its language code`);
      const byLang: Partial<Record<Lang, string[]>> = {};
      for (const l of languages) {
        if (!entries.some((e) => e.isDirectory() && e.name === l)) continue;
        const files = fs.readdirSync(path.join(dir, l), { withFileTypes: true }).filter((e) => e.isFile() && !e.name.startsWith("."));
        for (const f of files.filter((x) => !/\.pdf$/i.test(x.name))) out(`skipped ${l}/${f.name}: only .pdf files are read`);
        byLang[l] = files.filter((x) => /\.pdf$/i.test(x.name)).map((x) => x.name).sort();
      }
      if (!Object.keys(byLang).length) throw new Usage(`${dir} has no sub-folder named for a language of the trip (${languages.join(", ")})`);
      let pairs: PairedDocument[];
      try {
        pairs = pairFiles(byLang);
      } catch (e) {
        throw new Usage((e as Error).message);
      }
      if (!pairs.length) throw new Usage(`no .pdf files in ${dir}`);

      // The titles: the small file, then the terminal for what it lacks.
      const titlesFile = one("titles") ?? path.join(dir, "titles.json");
      const written = new Map<string, { key: string; titles: Record<string, unknown> }>();
      if (fs.existsSync(titlesFile)) {
        let json: unknown;
        try {
          json = JSON.parse(fs.readFileSync(titlesFile, "utf8"));
        } catch {
          throw new Usage(`${titlesFile} is not valid JSON; it should look like { "1": { "en": "Packing guide" } }`);
        }
        if (!json || typeof json !== "object" || Array.isArray(json)) throw new Usage(`${titlesFile} should be an object keyed by the pairing key`);
        for (const [k, v] of Object.entries(json)) {
          const key = titleKeyOf(k);
          const previous = written.get(key);
          if (previous) throw new Usage(`${titlesFile}: "${previous.key}" and "${k}" both match "${keyLabel(key)}". Use one titles entry per document.`);
          if (!v || typeof v !== "object" || Array.isArray(v)) throw new Usage(`${titlesFile}: "${k}" should be an object of titles by language code`);
          for (const l of Object.keys(v)) if (!languages.includes(l as Lang)) throw new Usage(`${titlesFile}: "${k}" has a title for ${l}, which is not one of the trip's languages (${languages.join(", ")})`);
          written.set(key, { key: k, titles: v as Record<string, unknown> });
        }
        for (const k of written.keys()) if (!pairs.some((p) => p.key === k)) out(`note: ${titlesFile} has titles for "${keyLabel(k)}", which matches no file`);
      }
      const docs: NewDocument[] = [];
      const lacking: string[] = [];
      for (const p of pairs) {
        const titles: DocumentTitles = {};
        for (const l of languages) {
          const given = written.get(p.key)?.titles[l];
          if (given !== undefined && typeof given !== "string") throw new Usage(`${titlesFile}: the ${l} title of "${keyLabel(p.key)}" should be text`);
          let text: string | undefined = given;
          const named = Object.entries(p.files).map(([fl, f]) => `${fl}/${f}`).join(", ");
          if (!text?.trim() && env.ask) text = (await env.ask(`Title of "${keyLabel(p.key)}" (${named}) in ${l}: `)).trim();
          if (!text?.trim()) lacking.push(`"${keyLabel(p.key)}" in ${l}`);
          else titles[l] = checkTitle(l, text, `title of "${keyLabel(p.key)}"`);
        }
        const uploads: Upload[] = languages.flatMap((l) => (p.files[l] ? [{ lang: l, file: path.join(dir, l, p.files[l]!), bytes: readFileChecked(path.join(dir, l, p.files[l]!)) }] : []));
        docs.push({ label: `${docs.length + 1}. ${keyLabel(p.key)}`, titles, uploads });
      }
      if (lacking.length)
        throw new Usage(`titles missing for ${lacking.join("; ")}. Every document needs a title in each of the trip's languages (${languages.join(", ")}): put them in ${titlesFile} as { "<key>": { "<code>": "<title>" } }, or run this at a terminal to be asked.`);
      const forWhom = audience();
      const t = topic();
      const parsed = resume?.match(RESUME_CODE);
      if (resume !== undefined && !parsed) throw new Usage("invalid --resume code: use the code printed by add-folder");
      if (parsed && Date.now() - Number(parsed[1]) >= RESUME_WINDOW_MS) throw new Usage("the --resume code has expired. Use plan documents list to check which files were uploaded.");
      out(`would ${resume ? "resume importing" : "add"} ${docs.length} document${docs.length === 1 ? "" : "s"}:`);
      for (const d of docs) out(describe(d, forWhom, t, languages));
      if (!gate(docs, docs.length === 1 ? "it" : "them")) return 0;
      // Receipts are per account. Bind the code to the account ID, so renewing the session still works.
      const { id } = await readTrip<{ id?: string }>("/api/me");
      if (!id) throw new ApiError("could not confirm the signed-in account");
      const started = parsed?.[1] ?? String(Date.now());
      const nonce = parsed?.[2] ?? randomUUID();
      const plan = docs.map((d) => [d.label, d.titles, d.uploads.map((u) => [u.lang, sha256(u.bytes)])]);
      const digest = sha256(JSON.stringify([started, nonce, conn.base, id, forWhom, t, plan]));
      if (parsed && parsed[3] !== digest) throw new Usage("the --resume code does not match this trip, account or import. Check the code and use the original titles, files, audience and topic.");
      const importCode = `${started}.${nonce}.${digest}`;
      out(`If interrupted, add --resume ${importCode} to the same command. Resume within 60 days with the same account and input.`);
      for (const d of docs) {
        try {
          await send(d, forWhom, t, importCode);
        } catch (e) {
          out(`import stopped at ${d.label}`);
          throw e;
        }
      }
      return 0;
    }

    default:
      throw new Usage(USAGE);
  }
}
