/**
 * "Add to this day" from the Map page (a pin card or a Near list row). Today and tomorrow (useCanEditDay) it adds the
 * stop for everyone at once through the write queue, exactly as the Day page's Add a stop does with a planned item
 * (a shop goes into the day's nearest shopping block, or starts one: useAddShop); on a later day it offers the group suggestion instead. Family and read-only views get nothing.
 *
 *   <AddToDay item={index.get(id)} date="2026-11-18" />
 */
import clsx from "clsx";
import { Plus } from "lucide-react";
import { SuggestChangeButton } from "@/components/collab/SuggestChange";
import { t } from "@/i18n";
import { useToday } from "@/lib/clock";
import { fmtDay } from "@/lib/dates";
import { useCanEditDay, useDayPlan } from "@/lib/day-plan";
import { useItemIndex } from "@/lib/items";
import type { IndexedItem } from "@/lib/items";
import { usePeople } from "@/lib/people";
import { stopEditWrite } from "@/lib/stop-edit-writes";
import { track } from "@/lib/track";
import { dayBlocksOf } from "@/shared/blocks";
import type { Experience } from "@/shared/schema";
import { type AddedStopKind, addedStopKey, newStopEditId } from "@/shared/stop-edits";
import { useState } from "react";
import { recommendedFor, RetimeStop, type TimedStop, useAddShop } from "@/components/itinerary/StopEdits";

/** What kind of stop a researched item makes (as the Day page's Add a stop does). */
export function stopKindOf(item: Pick<IndexedItem, "kind" | "item">): AddedStopKind {
  if (item.kind === "restaurant") return "meal";
  if (item.kind === "shop") return "shopping";
  if (item.kind === "experience") return (item.item as Experience).kind === "sight" ? "sight" : "activity";
  if (item.kind === "place" || item.kind === "destination") return "sight";
  return "free";
}

export function AddToDay({ item, date, className }: { item: IndexedItem; date: string; className?: string }) {
  const people = usePeople();
  const today = useToday();
  const canEdit = useCanEditDay(date);
  // "Change time" on the toast: a start and how long (the place's recommended length preselected).
  const [timing, setTiming] = useState<TimedStop | null>(null);
  const plan = useDayPlan(date);
  const index = useItemIndex();
  const addShop = useAddShop();
  // Nothing to add to a day that is over.
  if (!people.isTraveler || people.readOnly || (!canEdit && date < today)) return null;
  if (canEdit) {
    const add = () => {
      track("map.add", { detail: "now" });
      if (item.kind === "shop") {
        // After the day's last timed stop: the free gap runs from there.
        const above = plan.stops.map((p) => p.stop).filter((x) => x.time && !x.group).pop();
        addShop(item, { date, blocks: dayBlocksOf(plan.stops, (id) => index.get(id)), above: above && { time: above.time, end: above.end }, onChangeTime: setTiming });
        return;
      }
      const edit = { id: newStopEditId(), date, action: "add" as const, item_id: item.id, title: item.name_en, kind: stopKindOf(item) };
      const stop: TimedStop = { key: addedStopKey(edit), name: item.name_en, recommended: recommendedFor(item) };
      void people
        .write(stopEditWrite, { edit }, { toast: t.itinerary.edits.added, toastAlso: { label: t.itinerary.edits.changeTime, onClick: () => setTiming(stop) } })
        .catch(() => {});
    };
    return (
      <>
        <button type="button" onClick={add} className={clsx("btn btn-secondary btn-sm", className)}>
          <Plus size={14} aria-hidden className="text-accent" /> {t.map.add.button}
        </button>
        {timing && <RetimeStop stop={timing} date={date} onClose={() => setTiming(null)} />}
      </>
    );
  }
  // A later day: a change for the group to approve. The click is counted before the dialog opens.
  return (
    <span className="contents" onClickCapture={() => track("map.add", { detail: "suggest" })}>
      <SuggestChangeButton scope="add" targetId={date} itemName={`${fmtDay(date)} · ${item.name_en}`} label={t.map.add.suggest} city={item.city} date={date} className={className} />
    </span>
  );
}
