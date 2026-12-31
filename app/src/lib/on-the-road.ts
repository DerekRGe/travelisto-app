/**
 * Whether the trip has started and pages should stop nagging about it (switch `clear-pages`): no "63 days late", no "Book by" a date
 * that has passed. What was meant to be done before leaving is folded away, and what is still ahead says "Not booked yet".
 *
 *   const road = useOnTheRoad();
 */
import { underway, usePhase } from "@/lib/phase";
import { useSwitch } from "@/lib/switches";

export function useOnTheRoad(): boolean {
  const clear = useSwitch("clear-pages");
  const { mode } = usePhase();
  return clear && underway(mode);
}
