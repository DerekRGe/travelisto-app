/** The one open Explore "Add" form, so the capture sheet can open it (components/explore/QuickAdd.tsx `openQuickAdd`). */
export interface QuickAddRequest {
  /** Changes with every request, so a second open starts a fresh form. */
  nonce: number;
}
let current: QuickAddRequest | null = null;
let nonce = 0;
const subs = new Set<() => void>();
export const getQuickAddRequest = () => current;
export const subscribeQuickAddRequest = (f: () => void) => {
  subs.add(f);
  return () => void subs.delete(f);
};
export function requestQuickAdd() {
  current = { nonce: ++nonce };
  subs.forEach((f) => f());
}
/** Closes the request with this nonce. A late close from an older form (a slow save) does nothing once a newer request is open. */
export function closeQuickAddRequest(forNonce?: number) {
  if (forNonce !== undefined && current?.nonce !== forNonce) return;
  current = null;
  subs.forEach((f) => f());
}
