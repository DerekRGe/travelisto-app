/**
 * Whether a plan carries a local-currency amount (roadmap Q.3, finding N5, and the Q.17 review). A published version's counts and the
 * change log cannot say: a whole-plan replace logs one line of counts, and the counts have no budget rows or prices. So a publish
 * records this answer in its version's `counts.money` (1 or 0), and a version recorded before that is judged from its own stored
 * `source.json` (worker/trip-settings-change.ts).
 */

const filled = (v: unknown) => v !== undefined && v !== null && v !== "" && v !== 0;

/** True when the plan (the draft's source, as published beside each version) holds a budget row or a local price on any item. */
export function planHoldsMoney(source: unknown): boolean {
  const s = source as { budget?: { rows?: unknown[] }; items?: Record<string, { rows?: unknown[] } | undefined> } | null;
  if (!s || typeof s !== "object") return false;
  if ((s.budget?.rows?.length ?? 0) > 0) return true;
  for (const group of Object.values(s.items ?? {})) {
    for (const row of group?.rows ?? []) {
      const r = row as Record<string, unknown>;
      if (filled(r.est_local_night) || filled(r.price_local_pp)) return true;
    }
  }
  return false;
}
