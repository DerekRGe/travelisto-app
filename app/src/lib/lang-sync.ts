/**
 * Saving the language someone picked to their account (PUT /api/me/prefs), and saying how that went (roadmap D.16, F9).
 * The app changes language at once, on this device; the account follows. Kept outside any component, because the whole
 * app is drawn again in the new language the moment it is picked (i18n LangBoundary), and a component's own state would go with it.
 *
 *   saveLangToAccount("es-MX", people.saveLang);   // on a pick, and on "Try again"
 *   const sync = useLangSync();                    // "idle" | "saving" | "failed"
 *
 * Picks are saved one at a time, in the order made, and a pick that a newer one has replaced is not sent at all: so the
 * account ends on the last pick, and an older answer can never mark a newer pick as saved (or as failed).
 */
import { useSyncExternalStore } from "react";
import type { Lang } from "@/shared/languages";

export type LangSync = "idle" | "saving" | "failed";

let state: LangSync = "idle";
/** Counts picks: only the newest one's answer is shown. */
let turn = 0;
/** The saves in the order they were asked for. Never rejects. */
let queue: Promise<void> = Promise.resolve();
const listeners = new Set<() => void>();

function set(next: LangSync) {
  if (state === next) return;
  state = next;
  for (const l of listeners) l();
}

export function saveLangToAccount(lang: Lang, save: (lang: Lang) => Promise<void>): Promise<void> {
  const mine = ++turn;
  set("saving");
  queue = queue.then(async () => {
    if (mine !== turn) return;
    try {
      await save(lang);
      if (mine === turn) set("idle");
    } catch {
      if (mine === turn) set("failed");
    }
  });
  return queue;
}

const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
};

export const useLangSync = (): LangSync => useSyncExternalStore(subscribe, () => state, () => state);
