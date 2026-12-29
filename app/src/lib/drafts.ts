import { useCallback, useEffect, useRef, useState } from "react";
import { tripSettings } from "@/shared/trip-settings";

const prefix = () => `${tripSettings().storagePrefix}:draft:`;
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

interface Stored<T> {
  at: number;
  values: T;
}

function storedKeys(): string[] {
  try {
    return Object.keys(localStorage).filter((k) => k.startsWith(prefix()));
  } catch {
    return [];
  }
}

function drop(fullKey: string) {
  try {
    localStorage.removeItem(fullKey);
  } catch {
    /* private mode */
  }
}

function read<T>(key: string): T | undefined {
  try {
    const raw = localStorage.getItem(prefix() + key);
    if (!raw) return undefined;
    const d = JSON.parse(raw) as Stored<T>;
    if (Date.now() - d.at > MAX_AGE_MS) {
      drop(prefix() + key);
      return undefined;
    }
    return d.values;
  } catch {
    return undefined;
  }
}

function writeJson(key: string, valuesJson: string) {
  try {
    localStorage.setItem(prefix() + key, `{"at":${Date.now()},"values":${valuesJson}}`);
  } catch {
    /* private mode or full: typing still works, it just isn't kept */
  }
}

/** Drafts past their 7 days, including ones for forms nobody reopened. */
function sweepExpired() {
  for (const k of storedKeys()) {
    try {
      const d = JSON.parse(localStorage.getItem(k) ?? "") as Stored<unknown>;
      if (Date.now() - d.at > MAX_AGE_MS) drop(k);
    } catch {
      drop(k);
    }
  }
}

/** Sign-out: nothing typed on this phone stays behind for the next person. */
export function forgetDrafts() {
  for (const k of storedKeys()) drop(k);
}

/**
 * Keeps what someone typed in a form across a reload, in localStorage, for 7 days.
 * Pass only what's safe to leave on the phone: never confirmation codes, passport details or anything secret.
 *
 *   const { dirty, markClean } = useDirtyForm([amount, note]);
 *   const draft = useDraft(`quote:${id}`, { amount, note }, { enabled: open, dirty });
 *   // in the effect that fills the form, after the resets:
 *   const d = draft.load(); if (d) { setAmount(d.amount); setNote(d.note); }
 *   // <Dialog dirty={dirty || draft.restored} …>: a restored draft is unsaved work, even before the next keystroke.
 *   // on a successful save and on Discard: draft.clear()
 *
 * Nothing is written until load() has run for this key, so the values left over from the last opening can't
 * become a draft. `dirty` says the form has something worth keeping.
 */
export function useDraft<T>(key: string, values: T, { enabled = true, dirty }: { enabled?: boolean; dirty: boolean }) {
  const [restored, setRestored] = useState(false);
  const loadedKey = useRef<string | null>(null);
  const stored = useRef(false);
  const json = JSON.stringify(values);
  const latest = useRef(json);
  latest.current = json;
  // Values at the moment of clear(): the form still shows them until it closes or resets. They mustn't be saved again.
  const cleared = useRef<string | null>(null);

  const load = useCallback((): T | undefined => {
    sweepExpired();
    loadedKey.current = key;
    cleared.current = null;
    const found = read<T>(key);
    stored.current = found !== undefined;
    setRestored(found !== undefined);
    return found;
  }, [key]);

  const clear = useCallback(() => {
    drop(prefix() + key);
    stored.current = false;
    cleared.current = latest.current;
    setRestored(false);
  }, [key]);

  useEffect(() => {
    if (!enabled) {
      loadedKey.current = null;
      return;
    }
    if (loadedKey.current !== key || json === cleared.current) return;
    if (dirty || restored) {
      writeJson(key, json);
      stored.current = true;
    } else if (stored.current) {
      drop(prefix() + key);
      stored.current = false;
    }
  }, [key, enabled, dirty, restored, json]);

  return { load, clear, restored };
}
