/**
 * What a stop needs on the road, shared by the trip Home and the trip stop sheet: where Directions goes, the Chinese
 * name and address large and tap-to-copy, and the booking references.
 *
 *   <ChineseCard name={ref.name_local} address={item.address_local} where="sheet" />
 *   <BookingRefs targetId={ref.id} />
 *   <ToPayNote targetId={ref.id} />      // "€790 expected · Pay at check-in, Tue 2 Feb" with Paid (travelers)
 */
import { ArrowRight, Copy, Ticket } from "lucide-react";
import { Link } from "react-router";
import type { DirectionsTarget } from "@/components/DirectionsSheet";
import { AddressLine } from "@/components/itemView";
import { t } from "@/i18n";
import type { IndexedItem } from "@/lib/items";
import { usePeople } from "@/lib/people";
import { bookingIdOf } from "@/lib/booked";
import { useContent } from "@/lib/content";
import { dueWords, fmtDue, useToPay } from "@/lib/to-pay";
import { openPayDialog } from "@/components/bookings/PayDueDialog";
import { CJK_ALL_FROM_SYMBOLS, cjk } from "@/lib/cjk";
import { toast } from "@/lib/toast";
import { track } from "@/lib/track";
import type { TransportLeg } from "@/shared/schema";

/** "Lisbon Airport (local-script name)" → the English part and the local-script part. */
export const splitPlace = (place?: string) => {
  const zh = place?.match(new RegExp(`${cjk([CJK_ALL_FROM_SYMBOLS]).source}[${cjk([CJK_ALL_FROM_SYMBOLS]).source.slice(1, -1)}\\s\u00b7]*`))?.[0].trim();
  const en = place?.replace(cjk([CJK_ALL_FROM_SYMBOLS, [0xb7, 0xb7]], "+", "g"), " ").replace(/\s+/g, " ").trim();
  return { en: en || undefined, zh: zh || undefined };
};

/** Where Directions goes for a stop: its place, or for a leg, where it leaves from. */
export function directionsFor(name: string, ref?: IndexedItem): DirectionsTarget {
  if (ref?.kind === "transport") {
    const leg = ref.item as TransportLeg;
    const from = splitPlace(leg.from_place);
    return { name_en: from.en ?? name, name_local: from.zh, lat: leg.from_lat, lng: leg.from_lng };
  }
  const item = ref?.item as { address_local?: string } | undefined;
  return { name_en: ref?.name_en ?? name, name_local: ref?.name_local, address_local: item?.address_local, lat: ref?.lat, lng: ref?.lng };
}

/** The Chinese name and address, large, each tap-to-copy: for a driver or a waiter. */
export function ChineseCard({ name, address, where = "home" }: { name?: string; address?: string; where?: string }) {
  if (!name && !address) return null;
  const copied = () => track("stop.copy_address", { detail: where });
  return (
    <section aria-label={t.explore.sheet.showLocalName} className="mt-3 rounded-xl bg-sunken/60 px-3.5 py-2">
      {name && <AddressLine address={name} what="name" large onCopied={copied} />}
      {address && <AddressLine address={address} large onCopied={copied} />}
    </section>
  );
}

/** Booking references on a stop (one per traveler when booked separately): tap to copy, and a link to the booking. */
export function BookingRefs({ targetId: stopId }: { targetId: string }) {
  const people = usePeople();
  // A drive in a hire car shows the hire's confirmation: the booking is on the hire.
  const leg = useContent().data?.transport.find((l) => l.id === stopId);
  const targetId = leg ? bookingIdOf(leg) : stopId;
  const refs = people.bookingsFor(targetId).filter((b) => b.confirmation_ref && b.status !== "cancelled" && b.status !== "superseded");
  if (!refs.length) return null;
  const h = t.home.trip;
  const copy = (ref: string) =>
    navigator.clipboard?.writeText(ref).then(
      () => toast.success(h.refCopied),
      () => toast.error(t.explore.copy.failed),
    );
  return (
    <div className="mt-3 space-y-1">
      <p className="flex items-center gap-1.5 text-xs font-medium text-ink-3">
        <Ticket size={13} aria-hidden /> {h.ticket}
      </p>
      <ul className="flex flex-wrap gap-2">
        {refs.map((b) => (
          <li key={b.id}>
            <button type="button" onClick={() => void copy(b.confirmation_ref!)} aria-label={h.copyRef(b.confirmation_ref!)} title={h.refFor(b.user)} className="press inline-flex min-h-11 items-center gap-2 rounded-lg bg-sunken px-3 text-sm">
              {refs.length > 1 && <span className="text-ink-3">{b.user}</span>}
              <span className="font-mono font-semibold text-ink">{b.confirmation_ref}</span>
              <Copy size={14} className="text-ink-3" aria-hidden />
            </button>
          </li>
        ))}
        <li>
          <Link to={`/bookings?open=${encodeURIComponent(targetId)}`} className="hit inline-flex min-h-11 items-center gap-1 px-1 text-sm text-ink-2 underline decoration-line-strong underline-offset-2 hover:text-ink">
            {h.openBooking} <ArrowRight size={14} aria-hidden />
          </Link>
        </li>
      </ul>
    </div>
  );
}


/** What's still to pay on a stop's booking (src/shared/to-pay.ts), in highlight: expected, not spent. Paid opens the confirm sheet. */
export function ToPayNote({ targetId }: { targetId: string }) {
  const people = usePeople();
  const due = useToPay().filter((d) => d.target_id === targetId);
  if (!due.length || !people.isTraveler) return null;
  const m = t.money.toPay;
  return (
    <ul className="grid gap-2">
      {due.map((d) => (
        <li key={d.report.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl bg-highlight-soft px-3.5 py-2.5 text-sm">
          <span className="min-w-0 flex-1">
            <span className="block font-semibold tabular-nums text-highlight">{d.payLater ? m.expected(fmtDue(d.amount, d.currency)) : m.balance(fmtDue(d.amount, d.currency))}</span>
            <span className="block text-meta text-ink-2">
              {dueWords(d)} · {m.payer(d.payer)}
            </span>
          </span>
          {!people.readOnly && people.online && (
            <button type="button" onClick={() => openPayDialog(d.report.id)} className="btn btn-secondary btn-sm min-h-11">
              {t.common.act.paid}
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}
