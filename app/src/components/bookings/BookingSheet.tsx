import { useOnTheRoad } from "@/lib/on-the-road";
import { tripSettings } from "@/shared/trip-settings";
import { ArrowRight, Ticket, Wallet } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { Link } from "react-router";
import { t } from "@/i18n";
import { Dialog } from "@/components/Dialog";
import { IconTile } from "@/components/IconTile";
import { SheetStepper, useSheetKeys, type SheetNav } from "@/components/ItemSheet";
import { DotList } from "@/components/itemView";
import type { BookedRow } from "@/components/collab/bookings";
import { bookingAct, bookingWho, type ToBook } from "@/lib/before-trip";
import { actWords, bookingState, forWords, roadDates, roadState } from "@/lib/left-words";
import { ItemState } from "@/components/ItemState";
import { Tickets } from "@/components/collab/Tickets";
import { Journey } from "@/components/transport/Journey";
import { legLabel } from "@/components/transport/legs";
import { fmtDate, fmtDay } from "@/lib/dates";
import { KIND_META, legRoute, useCities, type IndexedItem } from "@/lib/items";
import type { BookingReport } from "@/shared/api";
import type { TransportLeg } from "@/shared/schema";
import { bookingTile, bookingTitle, cityLabel } from "./BookingRows";
import { OwnerControl } from "./OwnerControl";
import { PartyControl } from "./PartyControl";
import { TicketCards } from "./TicketCards";
import { usePeople } from "@/lib/people";
import { dueWords, fmtDue, useToPay } from "@/lib/to-pay";
import { openPayDialog } from "./PayDueDialog";

export type SheetTarget = { mode: "tobook"; item: ToBook } | { mode: "booked"; row: BookedRow };

/**
 * One booking's details, a side panel on laptops and a bottom sheet on phones, with ‹ › through
 * the list it was opened from. "To book": when and why, then "I booked this". "Booked": the
 * confirmation, cancellation terms, who booked it (with notes and cost) and the tickets.
 */
export function BookingSheet({
  target,
  today,
  open,
  onClose,
  nav,
  onBook,
  onEdit,
  canEdit,
  readOnly,
}: {
  target: SheetTarget;
  today: string;
  open: boolean;
  onClose: () => void;
  nav?: SheetNav;
  onBook: (id: string, name: string) => void;
  /** Correct or cancel one booking report */
  onEdit?: (r: BookingReport, name: string) => void;
  canEdit?: (r: BookingReport) => boolean;
  readOnly?: boolean;
}) {
  const root = useRef<HTMLDivElement>(null);
  const key = target.mode === "tobook" ? target.item.entry.id : target.row.targetId;
  const entry = target.mode === "tobook" ? target.item.entry : target.row.entry;
  const title = bookingTitle(entry);
  useSheetKeys(open, nav, root);
  // biome-ignore lint/correctness/useExhaustiveDependencies: stepping to another booking starts it at the top
  useEffect(() => {
    root.current?.parentElement?.scrollTo({ top: 0 });
  }, [key]);

  return (
    <Dialog open={open} onClose={onClose} variant="side" toolbar={nav && <SheetStepper nav={nav} />} title={title}>
      <div ref={root} key={key} className="flex flex-col gap-5 pb-2">
        <Header entry={entry} when={target.mode === "booked" ? target.row.when : undefined} />
        {entry?.kind === "transport" && (
          <div className="rounded-2xl bg-sunken/60 px-3.5 py-3">
            <Journey leg={entry.item as TransportLeg} fallback />
          </div>
        )}
        <Parts legs={target.mode === "tobook" ? target.item.parts : target.row.parts} />
        {target.mode === "tobook" ? <ToBookBody item={target.item} today={today} onBook={onBook} readOnly={readOnly} /> : <BookedBody row={target.row} today={today} readOnly={readOnly} onBook={!readOnly ? () => onBook(target.row.targetId, title) : undefined} onEdit={!readOnly && onEdit ? (r) => onEdit(r, title) : undefined} canEdit={canEdit} />}
        {entry && (
          <Link to={entry.href} className="btn btn-ghost -ml-2 self-start">
            {t.money.bookings.seeInPlan} <ArrowRight size={16} aria-hidden />
          </Link>
        )}
      </div>
    </Dialog>
  );
}

function Header({ entry, when }: { entry?: IndexedItem; when?: string }) {
  const cities = useCities();
  const tile = bookingTile(entry);
  const city = cityLabel(cities, entry?.city);
  return (
    <div className="flex items-center gap-3">
      <IconTile icon={tile.icon} tone={tile.tone} />
      <div className="min-w-0 text-sm">
        <p className="text-ink-2">
          <DotList parts={[entry && (entry.kind === "transport" ? legLabel((entry.item as TransportLeg).kind) : KIND_META[entry.kind].label), entry?.kind !== "transport" && city, when && fmtDay(when)].filter(Boolean)} />
        </p>
        {entry?.name_local && entry.kind !== "transport" && (
          <p lang={tripSettings().localScript?.lang} className="font-zh text-base text-ink">
            {entry.name_local}
          </p>
        )}
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="subhead mb-1">{label}</h3>
      <div className="text-sm text-ink-2">{children}</div>
    </section>
  );
}

/** The legs that ride on this booking (a car hire's drives), each a link to its day. */
function Parts({ legs }: { legs?: TransportLeg[] }) {
  if (!legs?.length) return null;
  return (
    <Field label={t.money.bookings.covers}>
      <ul className="divide-y divide-line">
        {legs.map((l) => (
          <li key={l.id}>
            <Link to={`/itinerary/${l.date}`} className="press flex min-h-11 items-center gap-3 py-2 hover:text-ink">
              <span className="w-20 shrink-0 text-xs text-ink-3">{fmtDate(l.date)}</span>
              <span className="min-w-0 flex-1 text-ink">{legRoute(l)}</span>
              <ArrowRight size={14} className="shrink-0 text-ink-3" aria-hidden />
            </Link>
          </li>
        ))}
      </ul>
    </Field>
  );
}

function ToBookBody({ item, today, onBook, readOnly }: { item: ToBook; today: string; onBook: (id: string, name: string) => void; readOnly?: boolean }) {
  const people = usePeople();
  const act = bookingAct(item, today);
  const road = useOnTheRoad();
  const who = bookingWho(item, people.itemOwners.get(item.entry.id), people.isMe);
  const st = road ? roadState(who) : bookingState(who, act.late);
  const ahead = road ? roadDates(act) : undefined;
  const when = ahead ? (ahead.when ?? ahead.forWhat) : actWords(act.act, act.date);
  const forWhat = ahead ? (ahead.when ? ahead.forWhat : undefined) : forWords(act.forDate);
  const b = t.money.bookings;
  return (
    <>
      {/* The same words as the row: the status part, the one date to act on, then what that date is for (W-F11). */}
      <div className="rounded-xl bg-sunken px-4 py-3">
        <ItemState state={st.state} words={st.words} />
        {when && <p className="mt-1 font-display text-lg font-medium text-ink">{when}</p>}
        {forWhat && <p className="text-sm text-ink-3">{forWhat}</p>}
      </div>
      {item.maybe && <p className="text-sm text-ink-2">{b.shortlistedNote}</p>}
      {!item.maybe && !(item.entry.kind === "transport" && (item.entry.item as TransportLeg).kind === "flight") && <OwnerLine id={item.entry.id} title={bookingTitle(item.entry)} />}
      {/* Who it is for (issue #76): a queued write, so it works with no signal too. */}
      <PartyControl entry={item.entry} />
      <button type="button" onClick={() => onBook(item.entry.id, item.entry.name_en)} disabled={readOnly} className="btn btn-primary w-full">
        <Ticket size={16} aria-hidden /> {t.common.act.booked}
      </button>
      {readOnly && <p className="-mt-3 text-xs text-ink-3">{b.offline}</p>}
    </>
  );
}

/** "Nobody has claimed this yet" / "Blair is booking this", with the control to change it. */
function OwnerLine({ id, title }: { id: string; title: string }) {
  const people = usePeople();
  if (!people.isTraveler) return null;
  const owner = people.itemOwners.get(id)?.owner;
  return (
    <div className="flex min-h-11 items-center justify-between gap-3 text-sm text-ink-2">
      <span>{owner ? t.money.bookings.ownerIs(owner) : t.money.bookings.nobodyYet}</span>
      <OwnerControl id={id} title={title} />
    </div>
  );
}

function BookedBody({ row, today, onBook, onEdit, canEdit, readOnly }: { row: BookedRow; today: string; onBook?: () => void; onEdit?: (r: BookingReport) => void; canEdit?: (r: BookingReport) => boolean; readOnly?: boolean }) {
  const b = t.money.bookings;
  // What's still to pay on this booking (a hotel paid at check-in) leads the sheet, with Mark as paid: any traveler, any day.
  const ids = new Set(row.tickets.flatMap((g) => g.reports.map((r) => r.id)));
  const due = useToPay().filter((d) => ids.has(d.report.id));
  return (
    <>
      {due.map((d) => (
        <section key={d.report.id} aria-label={t.money.toPay.title} className="rounded-2xl bg-highlight-soft px-4 py-3.5">
          <p className="font-display text-xl font-medium tabular-nums text-highlight">{d.payLater ? t.money.toPay.expected(fmtDue(d.amount, d.currency)) : t.money.toPay.balance(fmtDue(d.amount, d.currency))}</p>
          <p className="mt-0.5 text-sm text-ink-2">
            {dueWords(d)} · {t.money.toPay.payer(d.payer)}
          </p>
          <button type="button" onClick={() => openPayDialog(d.report.id)} disabled={readOnly} className="btn btn-primary mt-3 w-full">
            <Wallet size={16} aria-hidden /> {t.common.act.paid}
          </button>
        </section>
      ))}
      <Field label={b.confirmations(row.tickets.length)}>
        <TicketCards tickets={row.tickets} today={today} onEdit={onEdit} canEdit={canEdit} />
      </Field>
      {onBook && <button type="button" onClick={onBook} className={due.length ? "btn btn-secondary w-full" : "btn btn-primary w-full"}>{b.addPayment}</button>}
      <Tickets targetId={row.targetId} />
    </>
  );
}
