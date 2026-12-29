import { useEffect } from "react";
import { useLocation } from "react-router";
import { scrollBehavior } from "./motion";

/** How long a deep link keeps its target in place while the page above it settles. */
const SETTLE_MS = 4_000;

/**
 * Scrolls to the URL's #id once `ready`, and holds it there while content above changes height
 * (photos folding away), until the page settles or the person scrolls themselves.
 */
export function useHashAnchor(ready: boolean) {
  const { hash } = useLocation();
  useEffect(() => {
    if (!ready || !hash) return;
    const target = document.getElementById(hash.slice(1));
    if (!target) return;
    target.scrollIntoView?.({ behavior: scrollBehavior() });
    let height = document.body.scrollHeight;
    const observer = new ResizeObserver(() => {
      if (document.body.scrollHeight === height) return;
      height = document.body.scrollHeight;
      target.scrollIntoView?.({ behavior: "auto" });
    });
    observer.observe(document.body);
    const stop = () => {
      observer.disconnect();
      clearTimeout(timer);
      for (const e of USER_SCROLL) window.removeEventListener(e, stop);
    };
    const timer = setTimeout(stop, SETTLE_MS);
    for (const e of USER_SCROLL) window.addEventListener(e, stop, { passive: true });
    return stop;
  }, [ready, hash]);
}

const USER_SCROLL = ["wheel", "touchmove", "keydown"] as const;
