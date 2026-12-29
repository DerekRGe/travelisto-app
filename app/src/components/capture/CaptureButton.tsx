import clsx from "clsx";
import { CalendarPlus, Camera, Compass, Lightbulb, MapPin, Plus, Receipt, type LucideIcon } from "lucide-react";
import { useState } from "react";
import { BacklogComposer } from "@/components/collab/BacklogComposer";
import { EventForm } from "@/components/capture/EventForm";
import { CheckInButton } from "@/components/family/CheckInButton";
import { Dialog } from "@/components/Dialog";
import { openQuickAdd } from "@/components/explore/QuickAdd";
import { openJournalComposer } from "@/components/journal/PhotoButton";
import { openSpendDialog } from "@/components/spend/PaidButton";
import { t } from "@/i18n";
import { useToday } from "@/lib/clock";
import { usePeople } from "@/lib/people";
import { useNavMode } from "@/lib/nav-phase";
import type { PhaseMode } from "@/lib/phase";
import { track } from "@/lib/track";
import { tripReadOnly } from "@/shared/api";

type Choice = "link" | "explore" | "event" | "photo" | "spend" | "checkin" | "later";
const ICONS: Record<Choice, LucideIcon> = { link: Lightbulb, explore: Compass, event: CalendarPlus, photo: Camera, spend: Receipt, checkin: MapPin, later: Lightbulb };
/**
 * What the sheet offers follows the trip (post-trip UX U11): ideas and places to add while planning, the day's things on the
 * road (a place found on the way can still be added), money and photos after (the plan is over, so no new places).
 */
const CHOICES: Record<PhaseMode, Choice[]> = {
  planning: ["link", "explore", "event", "spend", "photo"],
  "final-week": ["link", "explore", "event", "spend", "photo"],
  trip: ["photo", "spend", "event", "explore", "checkin", "later"],
  after: ["photo", "spend"],
};

/**
 * The one capture control for travelers: a round button in the phone header (a bar the page scrolls under, so it is never
 * over a row; roadmap Q.21), a full button in the desktop sidebar. It opens a small sheet whose choices follow the trip: Link or idea · Event on a day · Spend · Photo or note
 * while planning; Photo or note · Spend · Event on a day · Tell family where you are · Idea for later on the road; Photo or note · Spend after. An idea
 * opens the idea composer (which queues offline like any other idea), the check-in its short form; Photo and Spend
 * hand over to the journal and spend dialogs.
 * Family, "View as family" and previews don't see it.
 *
 *   <CaptureButton variant="header" />  // phone     <CaptureButton variant="sidebar" />  // laptop
 */
export function CaptureButton({ variant }: { variant: "header" | "sidebar" }) {
  const people = usePeople();
  const [open, setOpen] = useState(false);
  const [stage, setStage] = useState<Choice | null>(null);
  // The choices never change under an open sheet (lib/nav-phase.ts).
  const mode = useNavMode();
  const today = useToday();
  if (people.isFamily || tripReadOnly(people.me)) return null;
  const c = t.capture;
  // The Explore add follows the Explore button's rule: whoever cannot write is not offered it.
  // An event changes a day: whoever cannot change one is not offered it (useCanEditDay's rule; the form lists the days).
  const choices = CHOICES[mode].filter((id) => (id === "explore" ? !people.readOnly : id === "event" ? !people.readOnly && people.isTraveler : true));
  const close = () => {
    setOpen(false);
    setStage(null);
  };
  const pick = (id: Choice) => {
    track("capture.pick", { detail: id });
    if (id === "photo") {
      close();
      openJournalComposer({});
    } else if (id === "spend") {
      close();
      openSpendDialog({});
    } else if (id === "explore") {
      close();
      openQuickAdd();
    } else setStage(id);
  };
  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-label={c.addLabel}
        onClick={() => {
          track("capture.open");
          setOpen(true);
        }}
        className={
          variant === "header"
            ? "capture-add btn btn-primary press size-[44px] min-h-0 shrink-0 rounded-full p-0"
            : "btn btn-primary press mt-3 h-11 w-full"
        }
      >
        <Plus size={variant === "header" ? 22 : 18} strokeWidth={2} aria-hidden />
        {variant === "sidebar" && c.addButton}
      </button>
      <Dialog open={open} onClose={close} title={stage === "checkin" ? c.checkinTitle : stage === "later" ? c.laterTitle : stage === "link" ? c.linkTitle : stage === "event" ? c.eventTitle : c.sheetTitle}>
        {stage === "event" ? (
          <EventForm onDone={close} />
        ) : stage === "checkin" ? (
          <div className="pb-2">
            <CheckInButton date={today} startOpen onDone={close} />
          </div>
        ) : stage ? (
          <div className="grid gap-2 pb-2">
            <p className="text-sm text-ink-3">{stage === "later" ? c.laterHint : c.linkHint}</p>
            <BacklogComposer bare autoFocus heading={stage === "later" ? c.laterTitle : c.linkTitle} onAdded={close} />
          </div>
        ) : (
          <ul className="grid grid-cols-2 gap-2 pb-2">
            {choices.map((id, i) => {
              const Icon = ICONS[id];
              return (
              // An odd last tile takes the whole row, so the grid never ends in a hole.
              <li key={id} className={choices.length % 2 === 1 && i === choices.length - 1 ? "col-span-2" : undefined}>
                <button type="button" onClick={() => pick(id)} className={clsx("press flex min-h-24 w-full flex-col items-start justify-between gap-2 rounded-xl border border-line bg-card p-3 text-left hover:border-ink-3")}>
                  <Icon size={22} className="text-accent" aria-hidden />
                  <span>
                    <span className="block text-copy font-semibold text-ink">{c.choices[id].label}</span>
                    <span className="block text-xs text-ink-3">{c.choices[id].hint}</span>
                  </span>
                </button>
              </li>
              );
            })}
          </ul>
        )}
      </Dialog>
    </>
  );
}
