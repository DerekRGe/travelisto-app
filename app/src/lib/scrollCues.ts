/**
 * Edge fades for .scroll-x chip rows: sets data-more="left right" to say which ends have more to scroll
 * (index.css draws the fade). One delegated setup rather than a hook per row, since rows appear on many pages.
 */
export function updateScrollCue(el: HTMLElement) {
  const max = el.scrollWidth - el.clientWidth;
  const more = [el.scrollLeft > 1 && "left", el.scrollLeft < max - 1 && "right"].filter(Boolean).join(" ");
  if (more) el.setAttribute("data-more", more);
  else el.removeAttribute("data-more");
}

export function initScrollCues() {
  let queued = false;
  const updateAll = () => {
    queued = false;
    for (const el of document.querySelectorAll<HTMLElement>(".scroll-x")) updateScrollCue(el);
  };
  const queue = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(updateAll);
  };
  document.addEventListener(
    "scroll",
    (e) => {
      if (e.target instanceof HTMLElement && e.target.classList.contains("scroll-x")) updateScrollCue(e.target);
    },
    { capture: true, passive: true },
  );
  window.addEventListener("resize", queue);
  void document.fonts?.ready.then(queue);
  // Rows mount with their page and gain or lose chips as filters change.
  new MutationObserver(queue).observe(document.documentElement, { subtree: true, childList: true });
  queue();
}
