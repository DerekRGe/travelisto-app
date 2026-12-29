/**
 * The number on the app's icon. The service worker sets it to the notifications on show (public/sw-push.js) and
 * lowers it when one is tapped. Opening the app any other way used to leave it there: now, whenever the app comes
 * on screen, the number is cleared and the notifications still on show are put away. What they were about is in
 * the app itself (the counts on Proposals and Journal).
 */
export async function clearAppBadge(): Promise<void> {
  try {
    if (typeof navigator === "undefined") return;
    if ("clearAppBadge" in navigator) await navigator.clearAppBadge();
    const reg = "serviceWorker" in navigator ? await navigator.serviceWorker.getRegistration() : undefined;
    // Left on show, they would be counted again when the next one arrives.
    for (const n of (await reg?.getNotifications?.()) ?? []) n.close();
  } catch {
    /* no badge support, or the browser refused: nothing to clear */
  }
}

/** Clear now if the app is on screen, and each time it comes back. */
export function installBadgeClear(): void {
  if (typeof document === "undefined") return;
  const clear = () => {
    if (document.visibilityState === "visible") void clearAppBadge();
  };
  clear();
  document.addEventListener("visibilitychange", clear);
  window.addEventListener("pageshow", clear);
}
