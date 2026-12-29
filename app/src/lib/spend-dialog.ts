/** The one open "Paid" dialog, so any screen can open it (components/spend/PaidButton.tsx `openSpendDialog`). */
export interface SpendDialogRequest {
  itemId?: string;
  date?: string;
  amount?: number;
  files?: File[];
  /** Changes with every request, so a second tap starts a fresh form. */
  nonce: number;
}
let current: SpendDialogRequest | null = null;
let nonce = 0;
const subs = new Set<() => void>();
export const getSpendRequest = () => current;
export const subscribeSpendRequest = (f: () => void) => {
  subs.add(f);
  return () => void subs.delete(f);
};
export function requestSpend(opts: Omit<SpendDialogRequest, "nonce"> = {}) {
  current = { ...opts, nonce: ++nonce };
  subs.forEach((f) => f());
}
export function closeSpendRequest() {
  current = null;
  subs.forEach((f) => f());
}
