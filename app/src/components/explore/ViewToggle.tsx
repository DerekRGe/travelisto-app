import clsx from "clsx";
import { List, Map as MapIcon } from "lucide-react";
import { useSyncExternalStore } from "react";
import { Segmented } from "@/components/ui/Segmented";
import { t } from "@/i18n";
import { LG_UP } from "@/lib/breakpoints";

export type View = "list" | "map";

/**
 * List / Map segmented toggle. The map only mounts while "map" is chosen, so
 * nothing loads over roaming data until someone asks for it.
 *   <ViewToggle value={view} onChange={setView} />
 */
export function ViewToggle({ value, onChange, className }: { value: View; onChange: (v: View) => void; className?: string }) {
  return (
    <Segmented
      label={t.explore.view}
      size="md"
      value={value}
      onChange={onChange}
      className={clsx("shrink-0", className)}
      options={[
        { id: "list", label: t.explore.list, icon: <List size={16} aria-hidden /> },
        { id: "map", label: t.explore.map, icon: <MapIcon size={16} aria-hidden /> },
      ]}
    />
  );
}

/** Live media query: one of lib/breakpoints for a width, so it agrees with Tailwind's `sm:` and `lg:`. */
export function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (cb) => {
      const m = matchMedia(query);
      m.addEventListener("change", cb);
      return () => m.removeEventListener("change", cb);
    },
    () => matchMedia(query).matches,
    () => false,
  );
}

export const useIsDesktop = () => useMedia(LG_UP);
