/**
 * Run `act` with the element `find` returns, as soon as it exists: now if it is already there, else when the page's
 * DOM changes and it appears. Gives up after `giveUpMs` (the content never came). Returns a cancel function.
 * A readiness wait: no polling, no fixed delay before acting.
 */
export function whenPresent<T extends Element>(find: () => T | null | undefined, act: (el: T) => void, giveUpMs = 5000): () => void {
  const now = find();
  if (now) {
    act(now);
    return () => {};
  }
  let stopped = false;
  const stop = () => {
    stopped = true;
    observer.disconnect();
    clearTimeout(timer);
  };
  const observer = new MutationObserver(() => {
    const el = find();
    if (!el || stopped) return;
    stop();
    act(el);
  });
  const timer = setTimeout(stop, giveUpMs);
  observer.observe(document.body, { childList: true, subtree: true });
  return stop;
}
