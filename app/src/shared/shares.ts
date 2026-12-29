/**
 * Who owes what part of one spend (migration 0037). `shares` is {name: amount} in the spend's own currency
 * and adds up to its amount within a cent; null/missing means an equal split between `split`.
 *
 *   evenParts(100, ["Alex", "Blair", "Casey"])      // { Alex: 33.34, Blair: 33.33, Casey: 33.33 }
 *   shareFraction({ amount: 90, split: [...], shares: { Alex: 60, Blair: 30 } }, "Alex")  // 2/3
 *
 * Settle up multiplies an entry's value (at its own date's rate) by each person's fraction, so every entry
 * still sums to zero in any currency. The cent-rounded parts here are for what people read and type.
 */
export type Shares = Record<string, number>;

export const round2 = (n: number) => Math.round(n * 100) / 100;
/** How far apart the shares' sum and the amount may be: one cent of rounding. */
export const SHARES_TOLERANCE = 0.01;

/** An equal split in whole cents; the leftover cents go to the first people, so the parts add up exactly. */
export function evenParts(amount: number, split: readonly string[]): Shares {
  const out: Shares = {};
  if (!split.length) return out;
  const total = Math.round(amount * 100);
  const base = Math.floor(total / split.length);
  const extra = total - base * split.length;
  split.forEach((n, i) => { out[n] = (base + (i < extra ? 1 : 0)) / 100; });
  return out;
}

/** True when every person has a positive amount and together they make the amount (within a cent). */
export function sharesAddUp(amount: number, shares: Shares): boolean {
  const values = Object.values(shares);
  return values.length > 0 && values.every((v) => Number.isFinite(v) && v > 0) && Math.abs(amount - values.reduce((a, v) => a + v, 0)) <= SHARES_TOLERANCE + 1e-9;
}

type Splittable = { amount: number; split: readonly string[]; shares?: Shares | null };

/** The part of the spend `who` owes, as a fraction of its value (they sum to 1 over the people in it). */
export function shareFraction(e: Splittable, who: string): number {
  if (e.shares) {
    const sum = Object.values(e.shares).reduce((a, v) => a + v, 0);
    return sum > 0 ? (e.shares[who] ?? 0) / sum : 0;
  }
  return e.split.includes(who) ? 1 / Math.max(1, e.split.length) : 0;
}

/** Everyone's part in the spend's currency, rounded to cents and adding up exactly to the amount. */
export function partsOf(e: Splittable): Shares {
  if (!e.shares) return evenParts(e.amount, e.split);
  const names = Object.keys(e.shares);
  const sum = Object.values(e.shares).reduce((a, v) => a + v, 0);
  // Scale away a cent of rounding, then give the last cents to the largest part.
  const out: Shares = {};
  for (const n of names) out[n] = round2((e.shares[n] / (sum || 1)) * e.amount);
  const off = round2(e.amount - Object.values(out).reduce((a, v) => a + v, 0));
  if (off && names.length) {
    const big = names.reduce((a, n) => (out[n] > out[a] ? n : a), names[0]);
    out[big] = round2(out[big] + off);
  }
  return out;
}

/** The people who owe something on it, in order. */
export const whoShares = (e: Splittable): string[] => (e.shares ? Object.keys(e.shares) : [...e.split]);

/** Rule checked by the worker: shares (when sent) name exactly the people in `split` and add up. Returns an error text or null. */
export function checkShares(amount: number, split: readonly string[], shares: Shares | null | undefined): string | null {
  if (!shares) return null;
  const names = Object.keys(shares);
  if (names.length !== new Set(split).size || names.some((n) => !split.includes(n))) return "shares must name exactly the people in split";
  if (!sharesAddUp(amount, shares)) return "shares must be positive and add up to the amount";
  return null;
}
