/**
 * The one status part (roadmap D.8, W-F17): a short word with a small mark before it, in a role colour. It is never colour
 * alone and it is the same size in every list: Bookings, Prepare's "Before we go", Home, Transport, Hotels, the Explore lists,
 * a destination and the days. The large seal (StatusBadge) is only the header of an item's own sheet or page.
 *
 *   <ItemState state="toBook" />                                  // ◌ To book
 *   <ItemState state="onIt" words={t.common.state.booking("Alex")} />
 *   <ItemState state="late" words={t.common.state.late(3)} />     // the problem mark (D.5), in ink: never the accent
 *   <ItemState state={itemState(hotel.status, booked)} />
 *
 * Accent stays for the action (the One Voice rule); every colour is a role, so it holds in any look, light and dark.
 */
import clsx from "clsx";
import { Check, CircleDashed, Circle, Star, TriangleAlert, UserRound, Wallet, CircleSlash, type LucideIcon } from "lucide-react";
import { t } from "@/i18n";
import { isBooked } from "@/lib/items";
import type { ItemStatus } from "@/shared/schema";

export type StateKind = "idea" | "shortlisted" | "chosen" | "toDo" | "toBook" | "onIt" | "late" | "done" | "booked" | "paid" | "toPay" | "rejected";

/** Each state's role (a text colour from the look), its mark, and whether the mark is filled (done, booked, paid). */
export const STATE_META: Record<StateKind, { role: string; mark: LucideIcon; filled?: boolean; strong?: boolean }> = {
  idea: { role: "text-ink-2", mark: Circle },
  shortlisted: { role: "text-highlight", mark: Star },
  chosen: { role: "text-positive", mark: Check },
  toDo: { role: "text-ink-2", mark: CircleDashed },
  toBook: { role: "text-ink-2", mark: CircleDashed },
  onIt: { role: "text-ink-2", mark: UserRound },
  late: { role: "text-ink", mark: TriangleAlert, strong: true },
  done: { role: "text-positive", mark: Check, filled: true },
  booked: { role: "text-positive", mark: Check, filled: true },
  paid: { role: "text-positive", mark: Check, filled: true },
  toPay: { role: "text-highlight", mark: Wallet },
  rejected: { role: "text-ink-3", mark: CircleSlash },
};

/** The state's own words; the ones that need a name, a count or an amount come from the caller. */
export function stateWords(state: StateKind): string {
  const s = t.common.state;
  switch (state) {
    case "onIt":
      return s.nobody;
    case "late":
      return s.late(1);
    case "toPay":
      return s.toPay("");
    default:
      return s[state];
  }
}

/** A plan item's state for a list: booked (the app has its booking), chosen, shortlisted, idea or not going. */
export function itemState(status: ItemStatus | undefined, booked = false): StateKind {
  if (booked || (status && isBooked(status))) return "booked";
  if (status === "chosen") return "chosen";
  if (status === "shortlisted") return "shortlisted";
  if (status === "rejected") return "rejected";
  return "idea";
}

export function ItemState({ state, words, className }: { state: StateKind; /** Words that carry a name, a count or an amount. */ words?: string; className?: string }) {
  const m = STATE_META[state];
  const Mark = m.mark;
  return (
    <span data-state={state} className={clsx("inline-flex min-w-0 max-w-full items-center gap-1 text-meta leading-snug", m.strong ? "font-semibold" : "font-medium", m.role, className)}>
      {m.filled ? (
        <span className="grid size-3.5 shrink-0 place-items-center rounded-full bg-positive text-on-accent" aria-hidden>
          <Mark size={10} strokeWidth={3.5} />
        </span>
      ) : (
        <Mark size={14} strokeWidth={state === "chosen" ? 3 : 2} className="shrink-0" aria-hidden />
      )}
      {words ?? stateWords(state)}
    </span>
  );
}
