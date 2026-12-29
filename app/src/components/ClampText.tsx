import clsx from "clsx";
import { useLayoutEffect, useRef, useState } from "react";
import { t } from "@/i18n";

const CLAMP = { 1: "line-clamp-1", 2: "line-clamp-2", 3: "line-clamp-3", 4: "line-clamp-4" } as const;

/**
 * Text cut to a few lines with a "Show more" button whenever it is actually cut off.
 * It re-measures when its box resizes: text inside a closed sheet or dialog measures as 0 high,
 * so a one-off measurement on mount missed the overflow and left a "…" with no way to read the rest.
 */
export function ClampText({
  children,
  lines = 2,
  className,
  textClassName,
  buttonClassName,
}: {
  children: string;
  lines?: 1 | 2 | 3 | 4;
  className?: string;
  /** Extra classes on the text, e.g. `sm:line-clamp-none` to clamp on phones only (the button then hides itself: nothing overflows). */
  textClassName?: string;
  buttonClassName?: string;
}) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [overflows, setOverflows] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure when the text changes; `children` isn't read, it changes the rendered height.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || open) return;
    const measure = () => setOverflows(el.scrollHeight > el.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [children, open]);
  return (
    <div className={className}>
      <p ref={ref} className={clsx("[overflow-wrap:anywhere]", !open && CLAMP[lines], textClassName)}>
        {children}
      </p>
      {(overflows || open) && (
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          className={clsx("hit mt-0.5 font-medium text-ink-2 underline decoration-line-strong underline-offset-2 hover:text-ink", buttonClassName)}
        >
          {open ? t.common.showLess : t.common.showMore}
        </button>
      )}
    </div>
  );
}
