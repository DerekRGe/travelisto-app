/**
 * The plan items a prep task books (`items` in data/prep-tasks.csv), read from the plan as it is now, so the
 * task sheet always shows the current flight, dates and times, and which ones already have a booking.
 *
 *   planItems(task, index, booked)
 *   // [{ id: "tr-mel-chc", name: "QF167 Faraway → Lisbon", when: "Tue 9 Feb · 09:10", booked: true, href: "/transport#tr-mel-chc" }]
 */
import type { Experience, Hotel, PrepTask, Restaurant, TransportLeg } from "@/shared/schema";
import { t } from "@/i18n";
import { fmtDay, fmtRange } from "@/lib/dates";
import type { IndexedItem } from "@/lib/items";

export interface PlanItem {
  id: string;
  name: string;
  /** "Tue 9 Feb · 09:10", or a stay's "10 – 12 Feb" */
  when?: string;
  booked: boolean;
  href: string;
}

const timed = (date?: string, time?: string) => (date ? [fmtDay(date), time].filter(Boolean).join(" · ") : undefined);

function nameAndWhen(x: IndexedItem): { name: string; when?: string } {
  if (x.kind === "transport") {
    const leg = x.item as TransportLeg;
    // A car hire is named by where we pick it up and return it; a flight keeps its number and route.
    const name = leg.kind === "car" ? t.prepare.planCar(leg.from_place === leg.to_place || !leg.to_place ? (leg.from_place ?? x.name_en) : x.name_en) : x.name_en;
    return { name, when: timed(leg.date, leg.depart_time) };
  }
  if (x.kind === "hotel") {
    const h = x.item as Hotel;
    return { name: x.name_en, when: h.check_in && h.check_out ? fmtRange(h.check_in, h.check_out) : undefined };
  }
  if (x.kind === "experience") {
    const e = x.item as Experience;
    return { name: x.name_en, when: timed(e.date, e.start_time) };
  }
  return { name: x.name_en, when: timed((x.item as Restaurant).date) };
}

/** The task's plan items in the order the task lists them. An id the plan no longer has is left out (the build refuses one). */
export function planItems(task: Pick<PrepTask, "items">, index: ReadonlyMap<string, IndexedItem>, booked: ReadonlySet<string>): PlanItem[] {
  return task.items.flatMap((id) => {
    const x = index.get(id);
    return x ? [{ id, ...nameAndWhen(x), booked: booked.has(id), href: x.href }] : [];
  });
}
