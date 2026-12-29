/**
 * The "New" mark on the card of an option planning help found (decided 2026-12-10, lib/explore-new.ts). It is also what says the option
 * was seen: `onSeen` is called once, when the mark itself has been on screen. A card that is not drawn (a filter, the map, a ballot's
 * short list) or is drawn out of sight (further down the page, in a closed group) has not been seen, so its option stays new.
 *
 *   <NewMark onSeen={() => markExploreSeen([item.id])} />
 */
import { useEffect, useRef } from "react";
import { t } from "@/i18n";

export function NewMark({ onSeen }: { onSeen: () => void }) {
  const ref = useRef<HTMLSpanElement>(null);
  const seen = useRef(onSeen);
  useEffect(() => {
    seen.current = onSeen;
  }, [onSeen]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // A browser that cannot say what is on screen: drawn is the best there is.
    if (typeof IntersectionObserver === "undefined") {
      seen.current();
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        io.disconnect();
        seen.current();
      },
      { threshold: 0.5 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <span ref={ref} className="rounded-full bg-highlight-soft px-2 py-0.5 text-xs leading-snug font-semibold text-highlight">
      {t.explore.card.isNew}
    </span>
  );
}
