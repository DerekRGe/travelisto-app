/**
 * Tap to translate people's own words (docs/spanish-plan.md, phase 4). The server translates by id
 * (POST /api/translate, Workers AI) and keeps each result in D1; this keeps them for the session too.
 *
 *   detectLang("¿Vamos al mercado?")   // "es-MX"
 *   await translateText({ kind: "comment", id, to: "en" })
 */
import type { Lang } from "@/shared/api";
import { track } from "./track";

export { detectLang } from "@/shared/detect-lang";

export interface TranslateRequest {
  kind: "comment" | "backlog" | "journal";
  id: string;
  field?: "body" | "title" | "resolution_note";
  to: Lang;
}

const done = new Map<string, string>();
const keyOf = (r: TranslateRequest, text: string) => `${r.kind}:${r.id}:${r.field ?? "body"}:${r.to}:${text}`;

export const cachedTranslation = (r: TranslateRequest, text: string) => done.get(keyOf(r, text));

/** The server couldn't translate without changing a fact. Being online again won't help. */
export class TranslationRefused extends Error {}

export async function translateText(r: TranslateRequest, text: string): Promise<string> {
  track("translate.tap", { detail: r.kind });
  const hit = done.get(keyOf(r, text));
  if (hit) return hit;
  const res = await fetch("/api/translate", {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(r),
  });
  if (res.status === 422) throw new TranslationRefused();
  if (!res.ok) throw new Error(`translate: ${res.status}`);
  const { text: out } = (await res.json()) as { text: string };
  done.set(keyOf(r, text), out);
  return out;
}
