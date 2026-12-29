/**
 * A trip icon from an image model (roadmap 5.13), for the routine: `npm run agent -- icon <prompt file>`.
 *
 * Reads the prompt from the file, asks the image model (Gemini or OpenAI, see `chooseProvider`) for one square picture, makes the three PNGs a trip icon is (512, 192 and
 * 180 px, centre-cropped square, with sharp), and stores them in the claimed trip as a candidate (POST /api/triage/icons, with the model
 * and the prompt). Prints the candidate's id, which the run puts in an owner proposal (`decider: owner`, `icon: <id>`): only the owner's
 * button makes it the trip's icon. `--out <dir>` also writes the three PNGs there, to look at.
 *
 * Environment: `IMAGE_PROVIDER` (`gemini` or `openai`; unset = whichever key is present, Gemini first), `GEMINI_API_KEY`/`OPENAI_API_KEY` (the routine's own; never the Worker's, never printed, logged or written anywhere), `GEMINI_IMAGE_MODEL` / `OPENAI_IMAGE_MODEL`
 * (defaults DEFAULT_IMAGE_MODEL / DEFAULT_OPENAI_IMAGE_MODEL), and the trip as for every run tool (`TRIP_API_URL`, `TRIP_RUN_TOKEN`). Each generation costs money: the
 * trip-look skill makes at most two a run. Exit code: 0 stored, 1 refused (the service or the trip said no), 2 usage (no key, no prompt).
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { ICON_SIZES, type IconSize } from "../src/shared/trip-icon";
import { type ApiConfig, ApiError, headersFor } from "./import/api";
import { type Io, UsageError } from "./plan";

export const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/interactions";
/** The API revision the request shape below was checked against (2026-11-30). */
const API_REVISION = "2026-05-20";
/** About 3 US cents an image (2026-11-30). */
export const DEFAULT_IMAGE_MODEL = "gemini-3.1-flash-lite-image";

/** The request for one square image. The service answers images in JPEG only (it refuses image/png). */
export function geminiRequest(prompt: string, model: string, key: string): { url: string; init: RequestInit } {
  return {
    url: GEMINI_URL,
    init: {
      method: "POST",
      headers: { "x-goog-api-key": key, "Content-Type": "application/json", "Api-Revision": API_REVISION },
      body: JSON.stringify({ model, input: [{ type: "text", text: prompt }], response_format: { type: "image", mime_type: "image/jpeg", aspect_ratio: "1:1" } }),
    },
  };
}

/** The service said no, or answered no image. `status` is its HTTP status when it refused. */
export class ImageServiceError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

/** Every object in a JSON value, depth first. */
function* objects(v: unknown): Generator<Record<string, unknown>> {
  if (Array.isArray(v)) for (const x of v) yield* objects(x);
  else if (isObj(v)) {
    yield v;
    for (const x of Object.values(v)) yield* objects(x);
  }
}

/**
 * The image in a successful answer. The answer's exact shape was not seen yet (the account had no credits when this was written), so
 * this walks it: the first block `{ type: "image", data: <base64> }` (the documented `steps[].content[]`), or an `inline_data` /
 * `inlineData` part as other Gemini APIs answer. No image: the error names the answer's text parts, which say why.
 */
export function imageFromResponse(json: unknown): Uint8Array {
  const texts: string[] = [];
  for (const o of objects(json)) {
    if (o.type === "image" && typeof o.data === "string" && o.data) return Uint8Array.from(Buffer.from(o.data, "base64"));
    const inline = isObj(o.inline_data) ? o.inline_data : isObj(o.inlineData) ? o.inlineData : null;
    if (inline && typeof inline.data === "string" && inline.data) return Uint8Array.from(Buffer.from(inline.data, "base64"));
    if (o.type === "text" && typeof o.text === "string") texts.push(o.text);
  }
  const said = texts.join(" ").trim().slice(0, 300);
  throw new ImageServiceError(said ? `The image service answered no image: ${said}` : "The image service answered no image.");
}

/** The words of a refusal: `{ error: { message, code } }`, with what the routine should do for the ones it can act on. */
function refusal(status: number, json: unknown): ImageServiceError {
  const e = isObj(json) && isObj(json.error) ? json.error : {};
  const said = typeof e.message === "string" ? e.message.slice(0, 300) : "";
  if (status === 402) return new ImageServiceError("The image service's prepaid credits are used up (402): no icon was made. The platform admin tops them up; skip the icon this run.", 402);
  if (status === 401 || status === 403) return new ImageServiceError(`The image service refused the key (${status}): no icon was made.`, status);
  return new ImageServiceError(`The image service refused the request (${status}${typeof e.code === "string" ? ` ${e.code}` : ""})${said ? `: ${said}` : ""}`, status);
}

export type ImageProvider = "gemini" | "openai";

export const OPENAI_URL = "https://api.openai.com/v1/images/generations";
/** OpenAI's "fast, high-quality everyday image generation" model, from its image generation guide (checked 2026-12-08). */
export const DEFAULT_OPENAI_IMAGE_MODEL = "gpt-image-2.6-flare";

/** The request for one square image from OpenAI's Image API: the answer is `data[0].b64_json`. */
export function openaiRequest(prompt: string, model: string, key: string): { url: string; init: RequestInit } {
  return {
    url: OPENAI_URL,
    init: {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model, prompt, n: 1, size: "1024x1024", quality: "medium" }),
    },
  };
}

/** The image in an OpenAI answer: `data[0].b64_json`. */
export function openaiImageFromResponse(json: unknown): Uint8Array {
  const first = isObj(json) && Array.isArray(json.data) ? json.data[0] : null;
  if (isObj(first) && typeof first.b64_json === "string" && first.b64_json) return Uint8Array.from(Buffer.from(first.b64_json, "base64"));
  throw new ImageServiceError("The image service answered no image.");
}

/**
 * Which service, key and model this run uses. `IMAGE_PROVIDER` names one (its key is then required); unset, whichever key is present,
 * Gemini first. No key: a UsageError (exit 2), which the trip-look skill reads as "skip the icon".
 */
export function chooseProvider(env: Record<string, string | undefined>): { provider: ImageProvider; key: string; model: string } {
  const named = env.IMAGE_PROVIDER?.trim().toLowerCase();
  if (named && named !== "gemini" && named !== "openai") throw new UsageError(`IMAGE_PROVIDER is "${named}": use gemini or openai (or leave it unset).`);
  const provider = (named as ImageProvider | undefined) ?? (env.GEMINI_API_KEY ? "gemini" : env.OPENAI_API_KEY ? "openai" : undefined);
  if (!provider) throw new UsageError("Neither GEMINI_API_KEY nor OPENAI_API_KEY is set: no icon is made (the trip-look skill skips this step).");
  if (provider === "gemini") {
    if (!env.GEMINI_API_KEY) throw new UsageError("GEMINI_API_KEY is not set: no icon is made (the trip-look skill skips this step).");
    return { provider, key: env.GEMINI_API_KEY, model: env.GEMINI_IMAGE_MODEL || DEFAULT_IMAGE_MODEL };
  }
  if (!env.OPENAI_API_KEY) throw new UsageError("OPENAI_API_KEY is not set: no icon is made (the trip-look skill skips this step).");
  return { provider, key: env.OPENAI_API_KEY, model: env.OPENAI_IMAGE_MODEL || DEFAULT_OPENAI_IMAGE_MODEL };
}

/** One image from the chosen service, as it sent it. The key goes in a header only. `model` is `provider/model`, as recorded with the candidate. */
export async function generateImage(prompt: string, env: Record<string, string | undefined>, fetcher: typeof fetch): Promise<{ bytes: Uint8Array; model: string }> {
  const { provider, key, model } = chooseProvider(env);
  const { url, init } = provider === "gemini" ? geminiRequest(prompt, model, key) : openaiRequest(prompt, model, key);
  const res = await fetcher(url, init);
  const json: unknown = await res.json().catch(() => null);
  if (!res.ok) throw refusal(res.status, json);
  return { bytes: provider === "gemini" ? imageFromResponse(json) : openaiImageFromResponse(json), model: `${provider}/${model}` };
}

/** The three PNGs of a trip icon, each a centre-cropped square of the picture. */
export async function iconSizes(image: Uint8Array): Promise<Record<IconSize, Uint8Array>> {
  const out = {} as Record<IconSize, Uint8Array>;
  for (const size of ICON_SIZES) out[size] = new Uint8Array(await sharp(image).resize(size, size, { fit: "cover", position: "centre" }).png().toBuffer());
  return out;
}

/** Takes `--name value` out of `argv`. */
function takeFlag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const v = argv[i + 1];
  argv.splice(i, v === undefined || v.startsWith("--") ? 1 : 2);
  return v === undefined || v.startsWith("--") ? undefined : v;
}

/** `agent icon <prompt file> [--out <dir>]`: generate, size and store one candidate; prints its id. */
export async function iconCommand(argv: string[], cfg: ApiConfig, io: Io): Promise<number> {
  const args = [...argv];
  const out = takeFlag(args, "out");
  const file = args.find((a) => !a.startsWith("--"));
  if (!file) throw new UsageError("usage: agent icon <prompt file> [--out <dir>]");
  const prompt = readFileSync(file, "utf8").trim();
  if (!prompt) throw new UsageError(`${file} is empty: write the icon's prompt in it.`);
  if (prompt.length > 4000) throw new UsageError("The prompt is over 4000 characters: shorten it.");
  const { bytes, model } = await generateImage(prompt, cfg.env, cfg.fetch);
  const pngs = await iconSizes(bytes);
  if (out) {
    mkdirSync(out, { recursive: true });
    for (const size of ICON_SIZES) writeFileSync(path.join(out, `icon-${size}.png`), pngs[size]);
  }
  const images = Object.fromEntries(ICON_SIZES.map((s) => [String(s), Buffer.from(pngs[s]).toString("base64")]));
  const res = await cfg.fetch(`${cfg.base}/api/triage/icons`, { method: "POST", headers: { ...headersFor(cfg, "plan"), "content-type": "application/json" }, body: JSON.stringify({ images, model, prompt }) });
  const json = (await res.json().catch(() => ({}))) as { id?: string; error?: string };
  if (!res.ok || !json.id) throw new ApiError(`POST /api/triage/icons -> ${res.status}: ${json.error ?? ""}`, res.status);
  io.out(json.id);
  return 0;
}
