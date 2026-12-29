/**
 * Who is signed in on this device, and what of theirs this device keeps: the remembered identity, the
 * per-account cached state, and the account generation that every late answer is checked against (M3).
 * Private copies are forgotten only on an explicit sign-out or the worker's `not_on_trip`.
 */
import { useCallback, useMemo, useRef, useState } from "react";
import type { Me, PeopleState } from "@/shared/api";
import { identityKey, legacyIdentityKey as legacyCacheKey } from "./content-urls";
import { forgetDrafts } from "./drafts";
import { forgetJournal, journalGeneration, setJournalGeneration } from "./journal";
import { resetJournalActivity } from "./journal-social";
import { clearPrivateOfflineData } from "./offline";
import { deleteOutbox } from "./outbox-store";
import { resetDraft } from "./plan-draft";
import { tripSettings } from "@/shared/trip-settings";

const LEGACY_OUTBOX_KEY = `${tripSettings().storagePrefix}:expense-outbox:v1`;
export const cacheKey = (email: string) => `${tripSettings().storagePrefix}:people-state:v2:${encodeURIComponent(email.trim().toLowerCase())}`;
const outboxKey = (email: string) => `${tripSettings().storagePrefix}:expense-outbox:v2:${encodeURIComponent(email.trim().toLowerCase())}`;

const SIGN_OUT_WAIT_MS = 2500;

export const now = () => new Date().toISOString();
export const sameEmail = (a?: string | null, b?: string | null) => (a ?? "").toLowerCase() === (b ?? "").toLowerCase();

export function readIdentity(): { me: Me; at: string } | null {
  try {
    const raw = localStorage.getItem(identityKey());
    if (raw) return JSON.parse(raw) as { me: Me; at: string };

    // One-time migration. The old state itself tells us which immutable email
    // owns it, so it can be moved without exposing it to another account.
    const legacy = localStorage.getItem(legacyCacheKey());
    if (!legacy) return null;
    const parsed = JSON.parse(legacy) as { state?: PeopleState; at?: string };
    if (!parsed.state?.me?.email) return null;
    const at = parsed.at ?? now();
    localStorage.setItem(cacheKey(parsed.state.me.email), JSON.stringify({ state: parsed.state, at }));
    localStorage.setItem(identityKey(), JSON.stringify({ me: parsed.state.me, at }));
    const oldOutbox = localStorage.getItem(LEGACY_OUTBOX_KEY);
    if (oldOutbox) localStorage.setItem(outboxKey(parsed.state.me.email), oldOutbox);
    localStorage.removeItem(legacyCacheKey());
    localStorage.removeItem(LEGACY_OUTBOX_KEY);
    return { me: parsed.state.me, at };
  } catch {
    return null;
  }
}
export function writeIdentity(me: Me) {
  localStorage.setItem(identityKey(), JSON.stringify({ me, at: now() }));
}
export function readCache(email: string): { state: PeopleState; at: string } | null {
  try {
    const raw = localStorage.getItem(cacheKey(email));
    const cached = raw ? (JSON.parse(raw) as { state: PeopleState; at: string }) : null;
    return cached?.state.me.email.toLowerCase() === email.toLowerCase() ? cached : null;
  } catch {
    return null;
  }
}
export function writeCache(email: string, state: PeopleState) {
  localStorage.setItem(cacheKey(email), JSON.stringify({ state, at: now() }));
}
/**
 * Forget an account's private data on this device: only on explicit sign-out or when the server says this account isn't on the trip.
 * Resolves when the waiting journal posts and the outbox are gone, so a sign-out can finish before the page leaves.
 * `onOutboxChain`: the outbox delete goes after any write already queued, so none of them can put it back.
 */
export function clearPrivateSession(email?: string, onOutboxChain: <T>(run: () => Promise<T>) => Promise<T> = (run) => run()): Promise<void> {
  try {
    if (email) {
      localStorage.removeItem(cacheKey(email));
    }
    localStorage.removeItem(identityKey());
    localStorage.removeItem(legacyCacheKey());
    localStorage.removeItem(LEGACY_OUTBOX_KEY);
  } catch {
    // In-memory state is still cleared by the caller.
  }
  forgetDrafts();
  // The plan draft held in memory (plan-draft.ts), whether or not an edit screen is open (A5).
  resetDraft();
  // The spend outbox and the write queue (write-queue.ts): nothing waiting may be sent for this account later.
  const outboxGone = email ? onOutboxChain(() => Promise.all([deleteOutbox(email), deleteOutbox(email, "writes")])).catch(() => {}) : Promise.resolve();
  void clearPrivateOfflineData();
  // A hung IndexedDB must not leave "Signing out…" on screen forever.
  return Promise.race([Promise.all([forgetJournal(email).catch(() => {}), outboxGone]).then(() => {}), new Promise<void>((done) => setTimeout(done, SIGN_OUT_WAIT_MS))]);
}

/**
 * The signed-in account in memory. `accountGen` is bumped whenever the account changes or is forgotten;
 * `resets` are the other layers' per-account state (overlays, outbox revisions, backoff), cleared with it.
 *
 * Any new layer that keeps per-account state in a ref MUST register a reset here (a `useLayoutEffect` that
 * sets `resets.current.<layer>`), or a late answer or backoff from one account can leak into the next.
 * Resets run in registration order (overlay, outbox, refresh) right after the generation bump. Layout
 * effects run before the first refresh (a plain effect), so every reset is in place before setAccount runs.
 */
export function useAccountSession() {
  const remembered = useMemo(readIdentity, []);
  // Do not render private cached state until /api/me either confirms its owner
  // or the request proves we are offline. This avoids an account-switch flash.
  const [identity, setIdentity] = useState<Me | null>(remembered?.me ?? null);
  const identityRef = useRef(identity);

  // ---- account generation (M3): bumped whenever the signed-in account changes or is forgotten. Every
  // response checks it before touching state, so a late answer for one account never lands in another's.
  const accountGen = useRef(journalGeneration());
  /**
   * The email /api/me last confirmed as signed in here (or, offline or expired, the remembered one, whose copies are this
   * device's own). The private plan waits for it to be the current account's (content.ts usePrivatePlan, A4).
   */
  const [confirmedEmail, setConfirmedEmail] = useState<string | null>(null);
  const resets = useRef<Record<string, () => void>>({});

  /** Switch the in-memory account. A different email starts a new generation and drops the old one's overlays and backoff. */
  const setAccount = useCallback((next: Me | null) => {
    const role = (m: Me | null) => (m ? (m.role ?? "traveler") : null);
    // A new email, signing out, or the same email changing role (traveler -> family): a new generation, so
    // nothing in flight for the old one (a flush, a mutation) can write back afterwards.
    if (!sameEmail(identityRef.current?.email, next?.email) || !next || role(identityRef.current) !== role(next)) {
      accountGen.current++;
      setJournalGeneration(accountGen.current);
      // The plan draft is a module store, not a layer of this provider: reset here, so it happens whether or not
      // an edit screen is open (A5).
      resetDraft();
      resetJournalActivity();
      for (const reset of Object.values(resets.current)) reset();
    }
    identityRef.current = next;
    setIdentity(next);
    // A device subscribed for someone else stops getting their notifications (R3). Not awaited.
    if (next) void import("./notify").then((m) => m.checkPushOwner(next.email)).catch(() => {});
  }, []);

  return { identity, setIdentity, identityRef, accountGen, resets, setAccount, confirmedEmail, confirmAccount: setConfirmedEmail };
}
