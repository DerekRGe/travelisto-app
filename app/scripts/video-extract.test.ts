// The blocked-download fallback in video_extract.py: when yt-dlp is refused, the video file is fetched through
// the links in ScrapeCreators' details response, and that paid response is shared with transcript.ts.
// Nothing here touches the network: a local server plays ScrapeCreators and the media servers.
// Response shapes are cut down from real responses (TikTok and Instagram, 2026-11-25).
import { execFile, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { writeClaim } from "./run-claim";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

const SCRIPTS = path.resolve(import.meta.dirname);
const APP = path.resolve(SCRIPTS, "..");
const hasPython = spawnSync("python3", ["--version"]).status === 0;

const VTT = "WEBVTT\n\n00:00:00.060 --> 00:00:02.660\nWe went to five dessert spots in Eastport\n";
const TIKTOK_URL = "https://vt.tiktok.com/ZStest123/";
const INSTA_URL = "https://www.instagram.com/reel/TESTreel123";

let server: Server;
let base = "";
let hits: string[] = [];
/** What the fake media servers answer: a video file, a 403, or a "200 OK" HTML refusal page. */
let media: "video" | "forbidden" | "html" = "video";
let details: "ok" | "notfound" = "ok";
/** What the fake Trip API was sent at POST /api/triage/video-credits, and whether it accepts it. */
let credits: { auth: string; body: unknown }[] = [];
let tripApi: "ok" | "refuse" = "ok";

const addr = (name: string, size = 20_000) => ({ data_size: size, url_list: [`${base}/media/${name}-a.mp4`, `${base}/media/${name}-b.mp4`] });
const tiktokBody = (extra: Record<string, unknown> = {}) => ({
  success: true,
  credits_charged: 1,
  transcript: VTT,
  aweme_detail: {
    desc: "5 of the most popular Eastport dessert spots #eastport #dessert",
    author: { unique_id: "nom_life", nickname: "Nom Life" },
    video: {
      duration: 91300,
      cover: { url_list: [`${base}/media/cover.jpg`] },
      download_addr: addr("watermarked"),
      download_no_watermark_addr: addr("h264"),
      play_addr: addr("h264"),
      play_addr_h264: addr("h264"),
      play_addr_bytevc1: addr("hevc"),
      bit_rate: [{ gear_name: "lowest_540_1", play_addr: addr("small") }],
      cla_info: { caption_infos: [{ caption_format: "webvtt", lang: "eng-US", language_code: "en", url: `${base}/media/captions.vtt` }] },
      ...extra,
    },
  },
});
const instagramBody = () => ({
  success: true,
  data: {
    xdt_shortcode_media: {
      __typename: "XDTGraphVideo",
      is_video: true,
      video_duration: 20.5,
      video_url: `${base}/media/reel.mp4`,
      owner: { username: "some_traveller" },
      edge_media_to_caption: { edges: [{ node: { text: "Westfield night market #westfield" } }] },
    },
  },
});

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = req.url ?? "";
    hits.push(url);
    if (url === "/api/triage/video-credits" && req.method === "POST") {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        credits.push({ auth: req.headers.authorization ?? "", body: JSON.parse(raw) });
        if (tripApi === "refuse") return void res.writeHead(401, { "content-type": "application/json" }).end('{"error":"Unauthorized"}');
        res.writeHead(201, { "content-type": "application/json" }).end('{"ok":true}');
      });
      return;
    }
    if (url.startsWith("/v1/transcript")) return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ content: "Spoken words about dessert spots", lang: "en" }));
    if (url.startsWith("/v2/tiktok/video") || url.startsWith("/v1/instagram/post")) {
      if (details === "notfound") return void res.writeHead(404, { "content-type": "application/json" }).end("{}");
      return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(url.startsWith("/v2") ? tiktokBody() : instagramBody()));
    }
    if (url.startsWith("/media/captions.vtt")) return void res.writeHead(200, { "content-type": "text/vtt" }).end(VTT);
    if (url.startsWith("/media/")) {
      if (media === "forbidden") return void res.writeHead(403).end("Access Denied");
      if (media === "html") return void res.writeHead(200, { "content-type": "text/html" }).end(`<html>${"blocked ".repeat(3000)}</html>`);
      return void res.writeHead(200, { "content-type": "video/mp4" }).end(Buffer.alloc(20_000, 7));
    }
    res.writeHead(500).end("unexpected");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

let out = "";
/** A claim file as `agent claim` leaves it (scripts/run-claim.ts), for the trip API at `api`; returns its path. */
function saveClaim(api: string): string {
  const file = path.join(out, `claim-${readdirSync(out).length}.json`);
  writeClaim({ api_url: api, run: "run-1", token: "run-token-value", expires_at: "2099-01-01T00:00:00Z" }, { TRIP_CLAIM_FILE: file });
  return file;
}
beforeEach(() => {
  out = mkdtempSync(path.join(tmpdir(), "video-extract-test-"));
  hits = [];
  media = "video";
  details = "ok";
  credits = [];
  tripApi = "ok";
});
afterEach(() => rmSync(out, { recursive: true, force: true }));

interface Ran {
  code: number;
  stdout: string;
  stderr: string;
}
/** Async on purpose: the fake server lives in this process, so a blocking spawn would never get an answer. */
function run(cmd: string, args: string[], env: Record<string, string> = {}): Promise<Ran> {
  return new Promise((resolve) => {
    execFile(
      cmd,
      args,
      { cwd: APP, encoding: "utf8", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", SCRAPECREATORS_API_BASE: base, SCRAPECREATORS_API_KEY: "test-key", SUPADATA_API_BASE: `${base}/v1`, SUPADATA_API_KEY: "", TRIP_API_URL: "", TRIP_RUN_TOKEN: "", TRIP_RUN_ID: "", TRIP_CLAIM_FILE: path.join(out, "no-claim.json"), TRIAGE_ENV_FILE: path.join(out, "no-triage.env"), ...env } },
      (err, stdout, stderr) => resolve({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0, stdout, stderr }),
    );
  });
}
/** Run a few lines of Python with video_extract imported as `v`; `arg` arrives as JSON in sys.argv[1]. */
const py = (code: string, arg: unknown = null, env: Record<string, string> = {}) =>
  run("python3", ["-c", `import json, sys\nsys.path.insert(0, ${JSON.stringify(SCRIPTS)})\nimport video_extract as v\narg = json.loads(sys.argv[1])\n${code}`, JSON.stringify(arg)], env);
const transcriptTs = (...args: string[]) => run(process.execPath, [path.join(APP, "node_modules/tsx/dist/cli.mjs"), path.join(SCRIPTS, "transcript.ts"), ...args]);
const apiCalls = () => hits.filter((h) => h.startsWith("/v1/") || h.startsWith("/v2/"));
const mediaCalls = () => hits.filter((h) => h.startsWith("/media/") && h.endsWith(".mp4"));
/** main() with yt-dlp replaced by a refusal, the way TikTok answers a cloud server. */
const BLOCKED_MAIN = `v.ytdlp = lambda url, out, meta_path: ["ERROR: [TikTok] 123: Unexpected response from webpage request"]\nsys.argv = ["video_extract.py", arg["url"], arg["out"], "--no-whisper"]\nsys.exit(v.main())`;

describe.skipIf(!hasPython)("video_extract.py: picking the video file's links from a details response", () => {
  it("TikTok: the plain no-watermark play file first, every server of it, the watermarked download last", async () => {
    const r = await py(`print(json.dumps(v.media_urls(arg, "tiktok")))`, tiktokBody());
    expect(r.stderr).toBe("");
    const urls = (JSON.parse(r.stdout) as [string, number | null][]).map(([u]) => u.replace(`${base}/media/`, ""));
    expect(urls).toEqual(["h264-a.mp4", "h264-b.mp4", "hevc-a.mp4", "hevc-b.mp4", "small-a.mp4", "small-b.mp4", "watermarked-a.mp4", "watermarked-b.mp4"]);
    expect(JSON.parse(r.stdout)[0][1]).toBe(20_000);
  });

  it("never offers a cover image or the caption file as the video", async () => {
    const r = await py(`print(json.dumps(v.media_urls(arg, "tiktok")))`, tiktokBody());
    expect(r.stdout).not.toContain("cover.jpg");
    expect(r.stdout).not.toContain("captions.vtt");
  });

  it("Instagram: the reel's video_url", async () => {
    const r = await py(`print(json.dumps(v.media_urls(arg, "instagram")))`, instagramBody());
    expect(JSON.parse(r.stdout)).toEqual([[`${base}/media/reel.mp4`, null]]);
  });

  it("an unknown or empty shape gives no links instead of an error", async () => {
    const r = await py(`print(json.dumps([v.media_urls(b, p) for b in arg for p in ("tiktok", "instagram")]))`, [{}, { aweme_detail: { video: { play_addr: null, bit_rate: null } } }, { data: { xdt_shortcode_media: { is_video: false } } }]);
    expect(r.stderr).toBe("");
    expect(JSON.parse(r.stdout)).toEqual([[], [], [], [], [], []]);
  });

  it("skips a rendition bigger than the size cap and takes the smaller one", async () => {
    const body = tiktokBody({ play_addr_h264: addr("huge", 9e9), play_addr: addr("huge", 9e9), download_no_watermark_addr: addr("huge", 9e9) });
    const r = await py(`urls = v.media_urls(arg["body"], "tiktok")\nprint(v.fetch_media(urls, arg["dest"], "https://www.tiktok.com/"))`, { body, dest: path.join(out, "video.mp4") });
    expect(r.stdout.trim()).toBe("True");
    expect(mediaCalls()).toEqual(["/media/hevc-a.mp4"]);
  });
});

describe.skipIf(!hasPython)("video_extract.py: blocked by the site", () => {
  it("downloads the file directly and saves the published captions where the normal pipeline reads them", async () => {
    const r = await py(`m = v.direct(arg["url"], arg["out"])\nprint(json.dumps(m))`, { url: TIKTOK_URL, out });
    const meta = JSON.parse(r.stdout);
    expect(meta).toMatchObject({ uploader: "nom_life", duration: 91.3, download: "direct" });
    expect(readFileSync(path.join(out, "video.mp4")).length).toBe(20_000);
    expect(readFileSync(path.join(out, "video.en.vtt"), "utf8")).toContain("five dessert spots");
    expect(apiCalls()).toHaveLength(1);
    expect(mediaCalls()).toEqual(["/media/h264-a.mp4"]);
  });

  it("Instagram: downloads the reel from its video_url", async () => {
    const r = await py(`m = v.direct(arg["url"], arg["out"])\nprint(json.dumps(m))`, { url: INSTA_URL, out });
    expect(JSON.parse(r.stdout)).toMatchObject({ uploader: "some_traveller", duration: 20.5, description: "Westfield night market #westfield", download: "direct" });
    expect(existsSync(path.join(out, "video.mp4"))).toBe(true);
    expect(apiCalls()).toHaveLength(1);
  });

  it("exits 3 when the media servers refuse too, with the caption kept for the relevance check", async () => {
    media = "forbidden";
    const r = await py(BLOCKED_MAIN, { url: TIKTOK_URL, out });
    expect(r.code).toBe(3);
    expect(r.stderr).toContain("BLOCKED");
    expect(apiCalls()).toHaveLength(1);
    expect(mediaCalls()).toHaveLength(6); // bounded: not every rendition on every server
    expect(readdirSync(out).filter((f) => f.startsWith("video."))).toEqual([]);
    const info = JSON.parse(readFileSync(path.join(out, "info.json"), "utf8"));
    expect(info).toMatchObject({ creator: "nom_life", duration_s: 91.3, hashtags: ["eastport", "dessert"] });
  });

  it("treats a refusal page sent as 200 OK as a refusal", async () => {
    media = "html";
    const r = await py(BLOCKED_MAIN, { url: TIKTOK_URL, out });
    expect(r.code).toBe(3);
    expect(existsSync(path.join(out, "video.mp4"))).toBe(false);
  });

  it("exits 3 without calling anything when there is no key", async () => {
    const r = await py(`v.env = lambda k: ""\n${BLOCKED_MAIN}`, { url: TIKTOK_URL, out });
    expect(r.code).toBe(3);
    expect(hits).toEqual([]);
  });

  it("never prints the key", async () => {
    media = "forbidden";
    const r = await py(BLOCKED_MAIN, { url: TIKTOK_URL, out }, { SCRAPECREATORS_API_KEY: "sekret-key-value" });
    expect(r.stdout + r.stderr).not.toContain("sekret-key-value");
    expect(readFileSync(path.join(out, "scrapecreators-details.json"), "utf8")).not.toContain("sekret-key-value");
  });

  it("leaves YouTube and other sites alone: exit 3, no credit", async () => {
    const r = await py(BLOCKED_MAIN, { url: "https://www.youtube.com/watch?v=abc", out });
    expect(r.code).toBe(3);
    expect(hits).toEqual([]);
  });

  it("a failure that isn't a block spends nothing", async () => {
    const r = await py(`v.ytdlp = lambda url, out, meta_path: ["ERROR: Video unavailable"]\nsys.argv = ["x", arg["url"], arg["out"]]\nsys.exit(v.main())`, { url: TIKTOK_URL, out });
    expect(r.code).toBe(1);
    expect(hits).toEqual([]);
  });
});

describe.skipIf(!hasPython)("one details credit per video, shared by video_extract.py and transcript.ts", () => {
  it("a second blocked run in the same folder reuses the saved details", async () => {
    media = "forbidden";
    await py(BLOCKED_MAIN, { url: TIKTOK_URL, out });
    const again = await py(BLOCKED_MAIN, { url: TIKTOK_URL, out });
    expect(again.code).toBe(3);
    expect(again.stderr).toContain("no credit");
    expect(apiCalls()).toHaveLength(1);
  });

  it("transcript.ts after a blocked video-extract run pays nothing more and still finds the captions", async () => {
    media = "forbidden";
    expect((await py(BLOCKED_MAIN, { url: TIKTOK_URL, out })).code).toBe(3);
    const r = await transcriptTs(TIKTOK_URL, out, "--only", "scrapecreators");
    expect(r.code).toBe(0);
    expect(apiCalls()).toHaveLength(1);
    const summary = JSON.parse(r.stdout);
    expect(summary.tried.join(" ")).toContain("no credit");
    expect(summary).toMatchObject({ duration_s: 91.3, transcript_source: "scrapecreators" });
    expect(readFileSync(path.join(out, "transcript.txt"), "utf8")).toContain("five dessert spots");
  });

  it("video_extract.py after transcript.ts reuses what transcript.ts saved", async () => {
    expect((await transcriptTs(TIKTOK_URL, out, "--only", "scrapecreators")).code).toBe(0);
    expect(apiCalls()).toHaveLength(1);
    const r = await py(`print(json.dumps(v.direct(arg["url"], arg["out"])))`, { url: TIKTOK_URL, out });
    expect(JSON.parse(r.stdout)).toMatchObject({ download: "direct" });
    expect(apiCalls()).toHaveLength(1);
  });

  it("Instagram details are shared the same way", async () => {
    media = "forbidden";
    expect((await py(BLOCKED_MAIN, { url: INSTA_URL, out })).code).toBe(3);
    const r = await transcriptTs(INSTA_URL, out, "--only", "scrapecreators");
    expect(r.code).toBe(4); // Instagram publishes no captions
    expect(JSON.parse(r.stdout)).toMatchObject({ creator: "some_traveller", duration_s: 20.5 });
    expect(apiCalls()).toHaveLength(1);
  });

  it("a 'no such video' answer is remembered too", async () => {
    details = "notfound";
    expect((await py(BLOCKED_MAIN, { url: TIKTOK_URL, out })).code).toBe(3);
    await py(BLOCKED_MAIN, { url: TIKTOK_URL, out });
    expect(apiCalls()).toHaveLength(1);
  });

  it("details saved for another video, or too long ago, are not reused", async () => {
    const file = path.join(out, "scrapecreators-details.json");
    writeFileSync(file, JSON.stringify({ url: "https://vt.tiktok.com/other/", platform: "tiktok", status: 200, fetched_at: Math.floor(Date.now() / 1000), body: tiktokBody() }));
    await py(`v.details(arg["url"], arg["out"], "tiktok")`, { url: TIKTOK_URL, out });
    expect(apiCalls()).toHaveLength(1);
    writeFileSync(file, JSON.stringify({ url: TIKTOK_URL, platform: "tiktok", status: 200, fetched_at: Math.floor(Date.now() / 1000) - 7 * 3600, body: tiktokBody() }));
    await py(`v.details(arg["url"], arg["out"], "tiktok")`, { url: TIKTOK_URL, out });
    expect(apiCalls()).toHaveLength(2);
  });
});

describe.skipIf(!hasPython)("video_extract.py records the credit it spends in the claimed trip (roadmap 5.2c)", () => {
  const BLOCKED_IDEA = BLOCKED_MAIN.replace('"--no-whisper"]', '"--no-whisper", "--idea", "bl-video-1"]');
  // The routine's later Bash calls have no TRIP_* variables: only the claim file `agent claim` saved.
  const runEnv = (api = base) => ({ TRIP_CLAIM_FILE: saveClaim(api) });
  // The media servers refuse, so every run ends as BLOCKED (exit 3) after the paid details call: the record changes no exit code.
  beforeEach(() => {
    media = "forbidden";
  });

  it("one credit for the paid details call, with the idea, as transcript.ts reports its own", async () => {
    const r = await py(BLOCKED_IDEA, { url: TIKTOK_URL, out }, runEnv());
    expect(r.code).toBe(3);
    expect(credits).toEqual([{ auth: "Bearer run-token-value", body: { service: "scrapecreators", credits: 1, backlog_id: "bl-video-1" } }]);
    // Reusing the saved details costs nothing, so nothing more is recorded.
    await py(BLOCKED_MAIN, { url: TIKTOK_URL, out }, runEnv());
    expect(credits).toHaveLength(1);
  });

  it("a 'no such video' answer is a spent credit too", async () => {
    details = "notfound";
    expect((await py(BLOCKED_MAIN, { url: TIKTOK_URL, out }, runEnv())).code).toBe(3);
    expect(credits.map((c) => c.body)).toEqual([{ service: "scrapecreators", credits: 1 }]);
  });

  it("a refused or unreachable Trip API never fails the extraction, and the token is never printed", async () => {
    tripApi = "refuse";
    const refused = await py(BLOCKED_MAIN, { url: TIKTOK_URL, out }, runEnv());
    expect(refused.code).toBe(3);
    expect(refused.stderr).toContain("credits: not recorded for scrapecreators (HTTP 401)");
    rmSync(path.join(out, "scrapecreators-details.json"));
    const down = await py(BLOCKED_MAIN, { url: TIKTOK_URL, out }, runEnv("http://127.0.0.1:1"));
    expect(down.code).toBe(3);
    expect(down.stderr).toContain("credits: not recorded for scrapecreators");
    expect(refused.stdout + refused.stderr + down.stdout + down.stderr).not.toContain("run-token-value");
  });

  it("no run claimed: nothing is sent", async () => {
    expect((await py(BLOCKED_MAIN, { url: TIKTOK_URL, out })).code).toBe(3);
    expect(credits).toEqual([]);
  });
});

describe.skipIf(!hasPython)("transcript.ts records each spend in the claimed trip (roadmap 5.10)", () => {
  const runEnv = (api = base) => ({ TRIP_CLAIM_FILE: saveClaim(api), SUPADATA_API_KEY: "test-key" });
  const tsWith = (env: Record<string, string>, ...args: string[]) => run(process.execPath, [path.join(APP, "node_modules/tsx/dist/cli.mjs"), path.join(SCRIPTS, "transcript.ts"), ...args], env);

  it("a ScrapeCreators call records 1 credit for the service, with the idea", async () => {
    const r = await tsWith(runEnv(), TIKTOK_URL, out, "--only", "scrapecreators", "--idea", "bl-1");
    expect(r.code).toBe(0);
    expect(credits).toEqual([{ auth: "Bearer run-token-value", body: { service: "scrapecreators", credits: 1, backlog_id: "bl-1" } }]);
  });

  it("a Supadata call records its cost: 2 credits a started minute", async () => {
    const r = await tsWith(runEnv(), TIKTOK_URL, out, "--only", "supadata", "--duration", "90");
    expect(r.code).toBe(0);
    expect(credits.map((c) => c.body)).toEqual([{ service: "supadata", credits: 4 }]);
  });

  it("a failed recording never fails the transcript, and the token is never printed", async () => {
    tripApi = "refuse";
    const refused = await tsWith(runEnv(), TIKTOK_URL, out, "--only", "scrapecreators");
    expect(refused.code).toBe(0);
    expect(refused.stderr).toContain("credits: not recorded for scrapecreators (HTTP 401)");
    expect(readFileSync(path.join(out, "transcript.txt"), "utf8")).toContain("five dessert spots");
    rmSync(path.join(out, "scrapecreators-details.json")); // the saved details would cost nothing, so nothing would be recorded
    const down = await tsWith(runEnv("http://127.0.0.1:1"), TIKTOK_URL, out, "--only", "scrapecreators");
    expect(down.code).toBe(0);
    expect(down.stderr).toContain("credits: not recorded for scrapecreators");
    expect(refused.stdout + refused.stderr + down.stdout + down.stderr).not.toContain("run-token-value");
  });

  it("no run claimed: nothing is sent", async () => {
    expect((await transcriptTs(TIKTOK_URL, out, "--only", "scrapecreators")).code).toBe(0);
    expect(credits).toEqual([]);
  });
});
