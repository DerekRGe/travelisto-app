/** Last-used currency, payer and split, per person on this device, so "the same again" is one number. */
import type { ExpenseCurrency } from "@/shared/api";
import { enterableCurrencies } from "@/shared/trip-settings";

export interface SpendMemory {
  currency?: ExpenseCurrency;
  paid_by?: string;
  /** People it was split between (even splits only: an amounts split isn't remembered). */
  split?: string[];
}
export interface Me {
  id?: string | null;
  name?: string | null;
}
/** Per person on this device, by account id (a rename keeps it). It used to be keyed by the lower-cased NAME: that value is moved over the first time it is read. */
const key = (me: Me) => (me.id ? `spend-last:${me.id}` : me.name ? `spend-last:${me.name.toLowerCase()}` : null);
const legacyKey = (me: Me) => (me.name ? `spend-last:${me.name.toLowerCase()}` : null);

function migrate(me: Me): void {
  const k = key(me);
  const old = legacyKey(me);
  if (!k || !old || k === old || localStorage.getItem(k) !== null) return;
  const v = localStorage.getItem(old);
  if (v === null) return;
  localStorage.setItem(k, v);
  localStorage.removeItem(old);
}

export function readSpendMemory(me: Me | undefined, travelers: readonly string[]): SpendMemory {
  const k = me && key(me);
  if (!me || !k) return {};
  try {
    migrate(me);
    const raw = JSON.parse(localStorage.getItem(k) ?? "{}") as SpendMemory;
    const split = Array.isArray(raw.split) ? raw.split.filter((n) => travelers.includes(n)) : [];
    return {
      ...(raw.currency && enterableCurrencies().includes(raw.currency) ? { currency: raw.currency } : {}),
      ...(raw.paid_by && travelers.includes(raw.paid_by) ? { paid_by: raw.paid_by } : {}),
      ...(split.length ? { split } : {}),
    };
  } catch {
    return {};
  }
}

export function writeSpendMemory(me: Me | undefined, m: SpendMemory): void {
  const k = me && key(me);
  if (!me || !k) return;
  try {
    migrate(me);
    localStorage.setItem(k, JSON.stringify({ ...(JSON.parse(localStorage.getItem(k) ?? "{}") as SpendMemory), ...m }));
  } catch {
    /* private window or blocked storage: it just won't be remembered */
  }
}
