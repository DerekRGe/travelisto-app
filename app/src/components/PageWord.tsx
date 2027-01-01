import clsx from "clsx";
import { useSwitch } from "@/lib/switches";
import type { PageWordKey } from "@/shared/page-words";
import { tripSettings } from "@/shared/trip-settings";

/** The trip's own word for a page in its local script, or undefined: the trip has none for it, or the feature is not out yet. */
export function usePageWord(page: PageWordKey | undefined): string | undefined {
  const on = useSwitch("page-words");
  return on && page ? tripSettings().localScript?.pageWords?.[page] : undefined;
}

/** A word in the trip's local script beside a title. Decoration: the title says the same in the reader's language, so a screen reader skips it. */
export function LocalWord({ children, className }: { children: string; className?: string }) {
  return (
    <span lang={tripSettings().localScript?.lang} className={clsx("zh", className)} aria-hidden>
      {children}
    </span>
  );
}

/** The page's word inside a heading that is not a PageHeader (Home, the map). Nothing when there is none. */
export function PageWord({ page, className = "mr-2 text-accent" }: { page: PageWordKey; className?: string }) {
  const word = usePageWord(page);
  return word ? <LocalWord className={className}>{word}</LocalWord> : null;
}
