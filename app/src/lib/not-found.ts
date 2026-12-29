/**
 * Whether the page on screen is the "not on the map" page. An unknown address belongs to no section, so the shell lights no tab while
 * it is shown (roadmap D.5): the page says so when it mounts and takes it back when it goes.
 */
import { useEffect, useSyncExternalStore } from "react";

let shown = 0;
const listeners = new Set<() => void>();
const emit = () => {
  for (const l of listeners) l();
};

/** Called by the not-found page: while it is mounted, no tab is the current one. */
export function useMarkNotFound(): void {
  useEffect(() => {
    shown++;
    emit();
    return () => {
      shown--;
      emit();
    };
  }, []);
}

/** Is the not-found page on screen? */
export function useNotFoundShown(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => shown > 0,
    () => false,
  );
}
