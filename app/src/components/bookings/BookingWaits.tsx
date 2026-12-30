import { Clock3 } from "lucide-react";
import { t } from "@/i18n";
import { withAssistantName } from "@/components/AssistantName";
import { ASSISTANT_DISPLAY_NAME, noAssistant } from "@/lib/assistant";
import { useNow } from "@/lib/clock";
import { useItemIndex } from "@/lib/items";
import { usePeople } from "@/lib/people";
import type { BookingReport } from "@/shared/api";
import { WAIT_DAYS, waitedOver } from "@/shared/waits";

/** The statuses the app shows as Chosen (lib/items.ts STATUS). */
const CHOSEN = new Set(["chosen", "booked", "confirmed"]);

/** When the plan last needed to follow this booking: its last change, else its making. */
const sinceOf = (b: BookingReport) => b.updated_at ?? b.created_at;

/**
 * Bookings the plan has not caught up with (roadmap O.10g): a booking made or changed in the app that the assistant has not lined the
 * plan up with for more than three days, and a cancelled or replaced one the plan still shows as chosen. Each says what a trip owner can
 * do by hand. Nothing renders while none has waited that long. Where no assistant runs, nothing ever marks a booking as followed, so the
 * plan itself says: a booked item it shows as chosen, or a cancelled one it does not, has nothing left to do.
 */
export function BookingWaits() {
  const people = usePeople();
  const now = useNow(60_000);
  const unsynced = (b: BookingReport) => !b.synced_at && !b.id.startsWith("tmp-");
  const active = (people.state?.bookings ?? []).filter((b) => unsynced(b) && waitedOver(sinceOf(b), WAIT_DAYS.booking, now));
  const closed = (people.state?.closed_bookings ?? []).filter((b) => unsynced(b) && waitedOver(sinceOf(b), WAIT_DAYS.cancelled, now));
  if (!active.length && !closed.length) return null;
  const byHand = noAssistant(people.state?.triage);
  // Replaced, not cancelled: another booking of the item stands, so the plan is right to show it.
  const booked = new Set((people.state?.bookings ?? []).map((b) => b.target_id));
  return <WaitingList active={active} closed={byHand ? closed.filter((b) => !booked.has(b.target_id)) : closed} byHand={byHand} />;
}

function WaitingList({ byHand, ...all }: { active: BookingReport[]; closed: BookingReport[]; byHand: boolean }) {
  const index = useItemIndex();
  const w = t.collab.waits;
  const h = t.byHand.waits;
  const inPlan = (b: BookingReport) => CHOSEN.has(index.get(b.target_id)?.status ?? "");
  const active = byHand ? all.active.filter((b) => !inPlan(b)) : all.active;
  // One reminder an item: a booking replaced by one that was cancelled in turn leaves two closed records of the same thing to do.
  const closed = byHand ? all.closed.filter((b, i) => inPlan(b) && all.closed.findIndex((c) => c.target_id === b.target_id) === i) : all.closed;
  if (!active.length && !closed.length) return null;
  const name = (b: BookingReport) => index.get(b.target_id)?.name_en ?? b.provider ?? b.target_id;
  return (
    <section aria-label={w.bookingsTitle} data-booking-waits className="mt-6 rounded-xl bg-highlight-soft px-3.5 py-3">
      <h2 className="flex items-center gap-1.5 text-sm font-medium text-ink">
        <Clock3 size={14} className="text-highlight" aria-hidden /> {w.bookingsTitle}
      </h2>
      <ul className="mt-1.5 grid gap-1.5 text-sm text-ink-2 [overflow-wrap:anywhere]">
        {active.map((b) => (
          <li key={b.id}>{byHand ? h.booking(name(b)) : withAssistantName(w.booking(ASSISTANT_DISPLAY_NAME, name(b)), true)}</li>
        ))}
        {closed.map((b) => (
          <li key={b.id}>{byHand ? h.cancelled(name(b)) : withAssistantName(w.cancelled(ASSISTANT_DISPLAY_NAME, name(b)), true)}</li>
        ))}
      </ul>
    </section>
  );
}
