// Fetch a video's caption, length and transcript from APIs, for when video-extract.sh is blocked
// (lines of defence 2 and 3; step 1 is the download itself).
//   2. ScrapeCreators (1 credit a call, credits never expire): the video's details (caption, length) and the
//      captions TikTok or YouTube already published. No AI. Instagram publishes no captions: details only.
//   3. Supadata (2 credits a minute, 100 free a month): AI transcript, only when step 2 found no captions and
//      the length from step 2 (or --duration) is known and at most --max-seconds (default 180). Supadata's
//      credits are never spent on the length check. Longer or unknown-length videos go to the trip owner's computer.
// Run: npx tsx scripts/transcript.ts <url> <out-dir> [--lang en] [--duration <s>] [--max-seconds 180] [--only scrapecreators|supadata] [--idea <backlog id>]
// Writes <out-dir>/info.json (same shape as video-extract.sh) and <out-dir>/transcript.txt, prints a summary.
// The TikTok / Instagram details response is saved as <out-dir>/scrapecreators-details.json. video-extract.sh
// saves the same file when its download is blocked. Whichever runs second reads it: no second credit.
// Exit: 0 ok · 1 API error (bad key, no credits, outage) · 2 usage / no API keys · 4 no transcript anywhere
//       · 5 too long (or length unknown) for Supadata: mark needs-local, the trip owner runs /process-videos.
// Keys: SCRAPECREATORS_API_KEY, SUPADATA_API_KEY in the environment or app/.triage.env. A missing key skips that step.
// Credits are shared by every trip: on a claimed run (TRIP_API_URL + TRIP_RUN_TOKEN) each spend is reported to the trip
// (POST /api/triage/video-credits, with --idea <backlog id> when given). Best effort: a failed report never fails the transcript.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { withClaim } from "./run-claim";

const here = dirname(fileURLToPath(import.meta.url));

function envFile(): Record<string, string> {
  // TRIAGE_ENV_FILE points elsewhere (the tests point it at a missing file, so a computer's own .triage.env never leaks in).
  const p = process.env.TRIAGE_ENV_FILE || join(here, "..", ".triage.env");
  const out: Record<string, string> = {};
  if (!existsSync(p)) return out;
  for (const line of readFileSync(p, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
  }
  return out;
}

const file = envFile();
// A run claimed in an earlier shell (scripts/run-claim.ts) fills in the trip address and run token the environment lacks.
const claimed = withClaim({ ...file, ...Object.fromEntries(Object.entries(process.env).filter(([, v]) => v)) });
const env = (k: string) => process.env[k] || file[k] || claimed[k] || "";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Platform = "tiktok" | "youtube" | "instagram" | "other";
const platformOf = (url: string): Platform =>
  /tiktok\.com/i.test(url) ? "tiktok" : /youtube\.com|youtu\.be/i.test(url) ? "youtube" : /instagram\.com/i.test(url) ? "instagram" : "other";

interface Info {
  title?: string | null;
  caption?: string;
  creator?: string | null;
  duration_s?: number | null;
}

/** Credits this run spent, by service: one per paid ScrapeCreators call, Supadata's per minute of video. */
/**
 * The base URL a key is sent to: the vendor's own host, or a local one (a test double on 127.0.0.1 or localhost). An override naming any
 * other host would send the key there, so it is refused (`SUPADATA_API_BASE`, `SCRAPECREATORS_API_BASE`).
 */
export function apiBase(name: string, override: string | undefined, official: string): string {
  if (!override) return official;
  let u: URL;
  try {
    u = new URL(override);
  } catch {
    throw new Error(`${name} is not a URL. Unset it to use ${official}.`);
  }
  const local = u.protocol === "http:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost");
  if (u.origin === new URL(official).origin || local) return override.replace(/\/+$/, "");
  throw new Error(`${name} must be ${new URL(official).origin} or a local http://127.0.0.1 or http://localhost address: the API key is sent to this host. Unset it to use ${official}.`);
}

export type Spent = Partial<Record<"scrapecreators" | "supadata", number>>;
const spent: Spent = {};

/**
 * Report what was spent to the claimed trip. Never throws: the transcript matters more than the tally, so a failure is one line on
 * stderr. Without a run (TRIP_API_URL and TRIP_RUN_TOKEN) there is no trip to report to, and nothing is sent.
 */
export async function reportCredits(s: Spent, e: (k: string) => string, backlogId: string | undefined, f: typeof fetch = fetch): Promise<number> {
  const base = e("TRIP_API_URL").replace(/\/+$/, "");
  const token = e("TRIP_RUN_TOKEN");
  if (!base || !token) return 0;
  const headers: Record<string, string> = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  if (e("CF_ACCESS_CLIENT_ID") && e("CF_ACCESS_CLIENT_SECRET")) Object.assign(headers, { "CF-Access-Client-Id": e("CF_ACCESS_CLIENT_ID"), "CF-Access-Client-Secret": e("CF_ACCESS_CLIENT_SECRET") });
  let sent = 0;
  for (const [service, credits] of Object.entries(s)) {
    if (!credits) continue;
    try {
      const res = await f(`${base}/api/triage/video-credits`, { method: "POST", headers, body: JSON.stringify({ service, credits, ...(backlogId ? { backlog_id: backlogId } : {}) }) });
      if (res.ok) sent++;
      else console.error(`credits: not recorded for ${service} (HTTP ${res.status})`);
    } catch (err) {
      console.error(`credits: not recorded for ${service} (${(err as Error).message})`);
    }
  }
  return sent;
}

/** An API refused for a reason worth telling the trip owner about (bad key, out of credits, outage). */
class ApiError extends Error {}

async function getJson(url: string, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { headers });
    const body: any = await res.json().catch(() => ({}));
    if (res.status === 429 && attempt < 3) {
      await sleep(2000 * (attempt + 1));
      continue;
    }
    return { status: res.status, body };
  }
}

/** 2xx → body; 404 → null (no such video or no captions); anything else → ApiError. */
async function call(who: string, url: string, headers: Record<string, string>): Promise<any | null> {
  const { status, body } = await getJson(url, headers);
  // A ScrapeCreators call that answered costs a credit (a 404 for a missing video too); Supadata is counted per video below.
  if (who === "ScrapeCreators" && status < 500 && status !== 401 && status !== 402 && status !== 403) spent.scrapecreators = (spent.scrapecreators ?? 0) + 1;
  if (status < 400) return body;
  if (status === 404) return null;
  const hint = status === 401 || status === 403 ? " (check the API key)" : status === 402 ? " (out of credits)" : "";
  throw new ApiError(`${who} ${status}: ${body?.message ?? body?.error ?? body?.details ?? "error"}${hint}`);
}

/** WebVTT → plain text: drop the header, cue numbers and timings, and repeated lines. */
function vttText(vtt: string): string {
  const lines = vtt
    .split(/\r?\n/)
    .map((l) => l.replace(/<[^>]+>/g, "").trim())
    .filter((l) => l && l !== "WEBVTT" && !/^\d+$/.test(l) && !l.includes("-->") && !/^(NOTE|Kind:|Language:)/.test(l));
  return lines.filter((l, i) => l !== lines[i - 1]).join(" ");
}

const secs = (ms: unknown) => (typeof ms === "number" && ms > 0 ? ms / 1000 : null);

// ---------------------------------------------------------------- the details response, paid for once per folder
// Same file name, fields and 6-hour limit as video_extract.py (the media links inside expire).
const DETAILS_FILE = "scrapecreators-details.json";
const DETAILS_MAX_AGE_S = 6 * 3600;

/** The video's details: the copy saved in `out` if there is one (free), else one call (1 credit), then saved. */
async function details(out: string, url: string, platform: Platform, endpoint: string, h: Record<string, string>, notes: string[]): Promise<any | null> {
  const path = join(out, DETAILS_FILE);
  try {
    const c = JSON.parse(readFileSync(path, "utf8"));
    if (c?.url === url && c.platform === platform && Date.now() / 1000 - Number(c.fetched_at ?? 0) <= DETAILS_MAX_AGE_S) {
      notes.push("reused the details saved in this folder (no credit)");
      return c.body && typeof c.body === "object" ? c.body : null;
    }
  } catch {
    // missing or unreadable: make the call
  }
  const body = await call("ScrapeCreators", endpoint, h);
  const saved = body && typeof body === "object" ? body : null;
  writeFileSync(path, JSON.stringify({ url, platform, status: saved ? 200 : 404, fetched_at: Math.floor(Date.now() / 1000), body: saved }));
  return saved;
}

// ---------------------------------------------------------------- 2. ScrapeCreators: details + existing captions
interface Step2 {
  info: Info;
  text: string;
  lang?: string;
  notes: string[];
}

async function scrapeCreators(url: string, platform: Platform, lang: string, out: string): Promise<Step2> {
  const h = { "x-api-key": env("SCRAPECREATORS_API_KEY") };
  const api = apiBase("SCRAPECREATORS_API_BASE", process.env.SCRAPECREATORS_API_BASE, "https://api.scrapecreators.com");
  const q = (o: Record<string, string>) => new URLSearchParams(o).toString();
  const notes: string[] = [];

  if (platform === "tiktok") {
    // One credit: caption, length and links to TikTok's own caption files.
    const body = await details(out, url, platform, `${api}/v2/tiktok/video?${q({ url, get_transcript: "true" })}`, h, notes);
    const d = body?.aweme_detail;
    if (!d) return { info: {}, text: "", notes: [...notes, "TikTok video not found (private or deleted?)"] };
    const info: Info = { caption: d.desc ?? "", creator: d.author?.nickname ?? d.author?.unique_id ?? null, duration_s: secs(d.video?.duration) };
    // get_transcript=true usually fills a top-level WebVTT `transcript`; else fetch a caption file ourselves.
    if (typeof body.transcript === "string" && vttText(body.transcript)) return { info, text: vttText(body.transcript), lang, notes };
    const tracks: any[] = d.video?.cla_info?.caption_infos ?? [];
    if (!tracks.length) return { info, text: "", notes: [...notes, "TikTok has no captions for this video"] };
    const pick = tracks.find((t) => String(t.language_code ?? t.lang ?? "").startsWith(lang)) ?? tracks[0];
    // The caption file is on TikTok's CDN (free). If that's blocked too, the transcript endpoint costs 1 more credit.
    const vtt = await fetch(pick.url)
      .then((r) => (r.ok ? r.text() : ""))
      .catch(() => "");
    let text = vttText(vtt);
    if (!text) {
      const t = await call("ScrapeCreators", `${api}/v1/tiktok/video/transcript?${q({ url, language: lang })}`, h);
      text = vttText(String(t?.transcript ?? ""));
      notes.push("TikTok's caption file was blocked; used the transcript endpoint (+1 credit)");
    }
    return { info, text, lang: pick.language_code ?? lang, notes };
  }

  if (platform === "youtube") {
    // YouTube almost always has captions: try them first (1 credit); details (length) only when there are none.
    const t = await call("ScrapeCreators", `${api}/v1/youtube/video/transcript?${q({ url, language: lang })}`, h);
    const text = String(t?.transcript_only_text ?? "").trim();
    if (text) return { info: {}, text, lang: t.language, notes };
    const d = await call("ScrapeCreators", `${api}/v1/youtube/video?${q({ url })}`, h);
    return {
      info: d ? { title: d.title ?? null, caption: d.description ?? "", creator: d.channel?.title ?? null, duration_s: secs(d.durationMs) } : {},
      text: "",
      notes: ["YouTube has no captions for this video"],
    };
  }

  if (platform === "instagram") {
    // Instagram publishes no captions: details only (caption text, length) so step 3 knows if it's short enough.
    const m = (await details(out, url, platform, `${api}/v1/instagram/post?${q({ url })}`, h, notes))?.data?.xdt_shortcode_media;
    if (!m) return { info: {}, text: "", notes: [...notes, "Instagram post not found (private or deleted?)"] };
    const info: Info = {
      caption: m.edge_media_to_caption?.edges?.[0]?.node?.text ?? "",
      creator: m.owner?.username ?? null,
      duration_s: typeof m.video_duration === "number" ? m.video_duration : null,
    };
    return { info, text: "", notes: [...notes, "Instagram publishes no captions"] };
  }

  return { info: {}, text: "", notes: [`doesn't cover ${platform} links`] };
}

// ---------------------------------------------------------------- 3. Supadata: AI transcript (short videos only)
async function supadata(url: string, lang: string): Promise<{ text: string; lang?: string }> {
  const h = { "x-api-key": env("SUPADATA_API_KEY") };
  const api = apiBase("SUPADATA_API_BASE", process.env.SUPADATA_API_BASE, "https://api.supadata.ai/v1");
  let body = await call("Supadata", `${api}/transcript?${new URLSearchParams({ url, lang, mode: "auto", text: "true" })}`, h);
  if (body?.jobId) {
    // Longer videos come back as a job; poll until done (about 1 s per minute of video).
    const job = body.jobId as string;
    const deadline = Date.now() + 5 * 60_000;
    for (;;) {
      await sleep(2000);
      body = await call("Supadata", `${api}/transcript/${job}`, h);
      if (body?.status === "completed") break;
      if (!body || body.status === "failed") return { text: "" };
      if (Date.now() > deadline) throw new ApiError("Supadata: transcript job took over 5 minutes");
    }
  }
  return { text: String(body?.content ?? "").trim(), lang: body?.lang };
}

/** Free caption fallback when step 2 didn't run or gave none: TikTok/YouTube oEmbed (TikTok rate-limits it sometimes). */
async function oembed(url: string, platform: Platform): Promise<Info> {
  const u =
    platform === "tiktok"
      ? `https://www.tiktok.com/oembed?url=${encodeURIComponent(url)}`
      : platform === "youtube"
        ? `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`
        : "";
  if (!u) return {};
  const { status, body } = await getJson(u).catch(() => ({ status: 0, body: {} as any }));
  return status === 200 ? { title: body.title ?? null, caption: platform === "tiktok" ? (body.title ?? "") : "", creator: body.author_name ?? null } : {};
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const opt = (k: string, d: string) => {
    const i = argv.indexOf(`--${k}`);
    return i >= 0 ? (argv.splice(i, 2)[1] ?? d) : d;
  };
  const lang = opt("lang", "en");
  const only = opt("only", "");
  const maxSeconds = Number(opt("max-seconds", "180"));
  const knownDuration = Number(opt("duration", "")) || null;
  const idea = opt("idea", "") || undefined;
  const [url, out] = argv;
  if (!url || !out) {
    console.error("usage: npx tsx scripts/transcript.ts <url> <out-dir> [--lang en] [--duration <s>] [--max-seconds 180] [--only scrapecreators|supadata] [--idea <backlog id>]");
    return 2;
  }
  if (!env("SCRAPECREATORS_API_KEY") && !env("SUPADATA_API_KEY")) {
    console.error("Neither SCRAPECREATORS_API_KEY nor SUPADATA_API_KEY is set (environment or app/.triage.env). See docs/automation.md.");
    return 2;
  }
  const useSC = !!env("SCRAPECREATORS_API_KEY") && only !== "supadata";
  const useSD = !!env("SUPADATA_API_KEY") && only !== "scrapecreators";
  mkdirSync(out, { recursive: true });
  const platform = platformOf(url);
  const tried: string[] = [];
  const note = (s: string) => {
    tried.push(s);
    console.error(s);
  };

  // A second run in the same folder (--only supadata after --only scrapecreators) keeps the first run's caption.
  const prev = join(out, "info.json");
  let info: Info = {};
  if (existsSync(prev)) {
    const p = JSON.parse(readFileSync(prev, "utf8"));
    info = { title: p.title, caption: p.caption, creator: p.creator, duration_s: p.duration_s };
  }
  let text = "";
  let tlang: string | undefined;
  let source = "";
  let hardError = false;
  let tooLong = false;

  if (useSC) {
    try {
      const r = await scrapeCreators(url, platform, lang, out);
      info = { ...info, ...Object.fromEntries(Object.entries(r.info).filter(([, v]) => v != null && v !== "")) };
      for (const n of r.notes) note(`scrapecreators: ${n}`);
      if (r.text) [text, tlang, source] = [r.text, r.lang, "scrapecreators"];
    } catch (e) {
      hardError = true;
      note(`scrapecreators: ${(e as Error).message}`);
    }
  } else if (only !== "supadata") note("scrapecreators: skipped, no SCRAPECREATORS_API_KEY");

  const duration = knownDuration ?? info.duration_s ?? null;
  if (!text && useSD) {
    if (duration == null) {
      tooLong = true;
      note("supadata: skipped, the video's length is unknown (needs ScrapeCreators or --duration)");
    } else if (duration > maxSeconds) {
      tooLong = true;
      note(`supadata: skipped, video is ${Math.round(duration)} s, over the ${maxSeconds} s limit`);
    } else {
      try {
        const r = await supadata(url, lang);
        spent.supadata = (spent.supadata ?? 0) + 2 * Math.max(1, Math.ceil(duration / 60));
        if (r.text) [text, tlang, source] = [r.text, r.lang, "supadata"];
        else note("supadata: no speech found");
      } catch (e) {
        hardError = true;
        note(`supadata: ${(e as Error).message}`);
      }
    }
  } else if (!text && only !== "scrapecreators") note("supadata: skipped, no SUPADATA_API_KEY");

  if (!info.caption) {
    const free = await oembed(url, platform);
    info = { ...free, ...Object.fromEntries(Object.entries(info).filter(([, v]) => v != null && v !== "")) };
  }
  const cap = info.caption ?? "";
  const result = {
    url,
    webpage_url: url,
    title: info.title ?? null,
    caption: cap,
    creator: info.creator ?? null,
    duration_s: duration,
    hashtags: [...new Set([...cap.matchAll(/#(\w+)/gu)].map((m) => m[1]))],
    transcript_source: source || null,
  };
  writeFileSync(join(out, "info.json"), JSON.stringify(result, null, 2));
  writeFileSync(
    join(out, "transcript.txt"),
    text
      ? `[transcript ${tlang ?? lang}, from ${source === "supadata" ? "Supadata (AI-generated)" : `the ${platform} captions via ScrapeCreators`}] ${text}`
      : `[no transcript: ${tried.join("; ")}]`,
  );
  console.log(JSON.stringify({ ...result, caption: cap.slice(0, 200), transcript_lang: tlang, transcript_chars: text.length, tried, credits: spent }, null, 2));
  await reportCredits(spent, env, idea);
  return text ? 0 : tooLong ? 5 : hardError ? 1 : 4;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
