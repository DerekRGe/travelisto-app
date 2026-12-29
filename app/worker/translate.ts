/** Tap to translate (docs/spanish-plan.md, phase 4). */
import { z } from "zod";
import { type Lang, LANGS } from "../src/shared/api";
import { factsKept, protectFacts, restoreFacts } from "../src/shared/facts";
import { now } from "./db";
import type { App } from "./env";
import { err, parse } from "./http";
import { withinRateLimit } from "./ratelimit";
import { tripSettings } from "../src/shared/trip-settings";
import { log } from "./log";
import { tripData } from "./trip-context";

// ---------- tap to translate (docs/spanish-plan.md, phase 4) ----------
// Takes the id of something people wrote, never free text, so only the trip's own words get translated.
const TRANSLATE_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
const FALLBACK_MODEL = "@cf/meta/m2m100-1.2b";
const LANG_NAMES: Record<Lang, string> = { en: "English", "es-MX": "Mexican Spanish (informal tú)" };

export async function sha256(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

/** Neither model kept the protected facts: trying again won't help, so it isn't reported as a network fault. */
export class FactsChanged extends Error {}

/** The facts go out as placeholders and come back from the message itself; dates are written for the reader. */
export async function machineTranslate(ai: Ai, source: string, to: Lang): Promise<string> {
  const facts: string[] = [];
  const text = protectFacts(source, facts);
  const restore = (reply: string) => {
    const r = restoreFacts(reply, facts, { lang: to });
    return "text" in r && factsKept(source, r.text) ? r.text : null;
  };
  let lost = false;
  try {
    const out = (await log.outbound("workers-ai", () => ai.run(TRANSLATE_MODEL as Parameters<Ai["run"]>[0], {
      messages: [
        {
          role: "system",
          content: `You translate short messages between friends planning a trip to ${tripSettings().country} into ${LANG_NAMES[to]}. Reply with only the translation, no notes or quotes. Keep text in other scripts, names of people and places, numbers, prices, times, dates, URLs and emoji exactly as they are. Tokens like {{F0}} stand for protected facts: keep each one exactly once, exactly as written. If the message is already in ${LANG_NAMES[to]}, reply with it unchanged.`,
        },
        { role: "user", content: text },
      ],
      max_tokens: 1024,
    }), { target: "workers_ai" })) as { response?: string };
    const reply = out.response?.trim();
    if (reply) {
      const restored = restore(reply);
      if (restored) return restored;
      lost = true;
    }
  } catch (e) {
    log.warn("translate.fallback", undefined, { err: e });
  }
  const out = (await log.outbound(
    "workers-ai",
    () =>
      ai.run(FALLBACK_MODEL as Parameters<Ai["run"]>[0], {
        text,
        source_lang: to === "en" ? "es" : "en",
        target_lang: to === "en" ? "en" : "es",
      }),
    { target: "workers_ai", retry: 1 },
  )) as { translated_text?: string };
  if (!out.translated_text?.trim()) throw lost ? new FactsChanged() : new Error("empty translation");
  const restored = restore(out.translated_text.trim());
  if (!restored) throw new FactsChanged();
  return restored;
}

const translateBody = z
  .object({
    kind: z.enum(["comment", "backlog", "journal"]),
    id: z.string().min(1).max(64),
    field: z.enum(["body", "title", "resolution_note"]).default("body"),
    to: z.enum(LANGS),
  })
  .strict();

export function registerTranslateRoutes(app: App) {
  app.post("/translate", async (c) => {
    const [body, bad] = await parse(c, translateBody);
    if (bad) return bad;
    // Family members can only translate journal posts they're allowed to read.
    const family = c.get("role") !== "traveler";
    if (family && body.kind !== "journal") return err(c, 403, "Only the travelers can see this");
    const row =
      body.kind === "journal"
        ? await tripData().prepare(`SELECT body AS text FROM journal_posts WHERE id=?${family ? " AND travelers_only=0" : ""}`).bind(body.id).first<{ text: string | null }>()
        : body.kind === "comment"
        ? await tripData().prepare("SELECT body AS text FROM comments WHERE id=?").bind(body.id).first<{ text: string | null }>()
        : await tripData().prepare(`SELECT ${body.field} AS text FROM backlog WHERE id=?`).bind(body.id).first<{ text: string | null }>();
    const text = row?.text?.trim();
    if (!text) return err(c, 404, "Nothing to translate");
    const hash = await sha256(text);
    // The translations table is only a cache: a fault reading or writing it costs a fresh translation, not the answer.
    const cached = await tripData().prepare("SELECT text FROM translations WHERE source_hash=? AND target_lang=?")
      .bind(hash, body.to)
      .first<{ text: string }>()
      .catch(() => null);
    // A row from before placeholders, or a tampered one, that lost a fact is translated again.
    if (cached && factsKept(text, cached.text)) return c.json({ text: cached.text, cached: true });
    if (!c.env.AI) return err(c, 503, "Translation isn't available here");
    if (!(await withinRateLimit(c.env.DB, `translate:${c.get("email")}`, 30))) return err(c, 429, "Too many translations at once. Try again in a minute.");
    let out: string;
    try {
      out = await machineTranslate(c.env.AI, text, body.to);
    } catch (e) {
      log.warn("translate.failed", { refused: e instanceof FactsChanged }, { err: e });
      if (e instanceof FactsChanged) return c.json({ error: "Couldn't translate this without changing a time, price or number" }, 422);
      return err(c, 503, "Couldn't translate that right now");
    }
    await tripData().prepare("INSERT OR REPLACE INTO translations (source_hash,target_lang,text,created_at) VALUES (?,?,?,?)")
      .bind(hash, body.to, out, now())
      .run()
      .catch(() => {});
    return c.json({ text: out, cached: false });
  });
}
