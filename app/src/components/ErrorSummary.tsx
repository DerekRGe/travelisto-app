import { useEffect, useId, useRef } from "react";
import { t } from "@/i18n";
import { focusInvalid } from "./Dialog";

export interface ErrorSummaryItem {
  /** Field name, then what's wrong with it. */
  label: string;
  message: string;
  target: () => HTMLElement | null | undefined;
}

/**
 * The problems of a failed submit, each one a jump to its field. Takes focus when it appears, so give it a new
 * `key` for each failed submit: <ErrorSummary key={attempt} items={…} />
 */
export function ErrorSummary({ items }: { items: ErrorSummaryItem[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useEffect(() => focusInvalid(ref.current), []);
  if (!items.length) return null;
  return (
    <div ref={ref} tabIndex={-1} role="group" aria-labelledby={titleId} className="problem-box px-3 py-2.5 text-sm outline-none">
      <p id={titleId} className="problem">
        {t.common.fixThese(items.length)}
      </p>
      <ul className="mt-1 grid gap-0.5">
        {items.map((item) => (
          <li key={item.label}>
            <button type="button" onClick={() => focusInvalid(item.target())} className="hit text-left text-ink underline underline-offset-2">
              {item.label}: {item.message}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
