import clsx from "clsx";
import { tripSettings } from "@/shared/trip-settings";
import { ArrowRight, ExternalLink, Navigation, Ticket, X } from "lucide-react";
import type { ReactNode } from "react";
import type { ItemStatus } from "@/shared/schema";
import { t } from "@/i18n";
import { iconOnly } from "@/components/ui/iconOnly";
import { isBooked, STATUS } from "@/lib/items";
import { useMoney } from "@/lib/currency";
import { usePeople } from "@/lib/people";
import { fmtStamp, fmtQuoteUnit, inCardUnit, useQuoteContext, type Estimate } from "@/lib/quotes";
import { QuotedMark } from "../quotes/PriceBlock";
import { ItemState, itemState } from "../ItemState";
import { laneOf } from "../StatusTabs";
import { VoteButtons, VoteTally } from "../VoteButtons";

export interface PinCardData {
  name: string;
  /** Shown only when the map asks for it (the Map page, `localNames`); otherwise Directions has it, for a driver. */
  nameLocal?: string;
  kindLine?: string;
  meta?: string;
  status?: ItemStatus;
  note?: string;
  color?: string;
  /** Data id: enables the real price, votes and booking reports from the people layer. */
  targetId?: string;
  estimate?: Estimate;
  /** "Check price on Trip.com" (pre-filled for hotels) or the item's own page. */
  link?: { href: string; label: string };
}

/**
 * The card a map pin opens: name (English only), kind and city, status (voting /
 * chosen / booked), price (a real quote, else the estimate), a short note,
 * votes for undecided options, then the booking link, Directions and See details. Rendered inside a
 * MapLibre popup on larger screens and as a bottom card over the map on phones
 * (MapView decides; this component only draws it).
 */
export function PinCard({
  data,
  variant,
  onClose,
  onDirections,
  onDetails,
  detailsLabel,
  info,
  actions,
  compact = false,
}: {
  data: PinCardData;
  variant: "popup" | "sheet";
  onClose: () => void;
  onDirections?: () => void;
  onDetails?: () => void;
  detailsLabel?: string;
  /** Lines under the status and price (the Map page's distances). */
  info?: ReactNode;
  /** Buttons after Directions and See details (the Map page's Add to this day). */
  actions?: ReactNode;
  /** Short maps: drop the note and tighten spacing. */
  compact?: boolean;
}) {
  const people = usePeople();
  const money = useMoney();
  const qc = useQuoteContext();
  const id = data.targetId;
  const s = data.status && STATUS[data.status];
  const voting = !!data.status && laneOf(data.status) === "options";
  const quote = id ? people.latestQuote(id) : undefined;
  // In the estimate's unit, so a hotel's stay total reads per night.
  const quoteUnit = quote && inCardUnit(quote, data.estimate?.basis, qc);
  const reports = id ? people.bookingsFor(id) : [];
  const booked = reports.length > 0 && !(data.status && isBooked(data.status));
  return (
    <div className={clsx("pin-card relative", variant === "popup" ? "w-[18rem] p-3.5" : compact ? "px-3.5 py-3" : "p-4")} role="dialog" aria-label={data.name}>
      <div className="flex items-start gap-2 pr-9">
        {data.color && <span className="mt-[5px] size-2.5 shrink-0 rounded-full" style={{ background: data.color }} aria-hidden />}
        {data.kindLine && <p className="min-w-0 text-xs font-medium text-ink-3">{data.kindLine}</p>}
      </div>
      <button type="button" onClick={onClose} className="press hit absolute top-2 right-2 grid size-8 place-items-center rounded-full text-ink-3 hover:bg-sunken hover:text-ink" aria-label={t.common.close} title={t.common.close} {...iconOnly("close")}>
        <X size={16} />
      </button>
      <h3 className="mt-1 font-display text-lead leading-snug font-medium text-ink">{data.name}</h3>
      {data.nameLocal && (
        <p lang={tripSettings().localScript?.lang} className="zh text-sm text-ink-2">
          {data.nameLocal}
        </p>
      )}

      {(s || booked) && (
        <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
          {s &&
            (voting ? (
              <span className="rounded-full bg-highlight-soft px-2 py-0.5 text-xs font-semibold text-highlight">{t.map.voting}</span>
            ) : (
              <ItemState state={itemState(data.status)} />
            ))}
          {booked && (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-positive">
              <Ticket size={14} aria-hidden /> {t.map.bookedBy([...new Set(reports.map((r) => r.user))].join(", "))}
            </span>
          )}
          {id && <VoteTally targetId={id} />}
        </div>
      )}

      {(quote || data.estimate || data.meta) && (
        <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-meta tabular-nums">
          {quote && quoteUnit ? (
            <span className="inline-flex items-center gap-1.5 font-semibold text-ink" title={t.map.quotedBy(fmtQuoteUnit(quote), quote.user, fmtStamp(quote.created_at))}>
              {money.quoteUnit(quoteUnit) ?? fmtQuoteUnit(quoteUnit)}
              <QuotedMark />
              <span className="font-normal text-ink-3">{t.map.byUser(quote.user)}</span>
            </span>
          ) : (
            data.estimate && (
              <span className="text-ink-2" title={t.map.estimateTitle}>
                {money.estimate(data.estimate)} <span className="text-ink-3">{t.map.est}</span>
              </span>
            )
          )}
          {data.meta && <span className="text-ink">{data.meta}</span>}
        </div>
      )}

      {info && <div className="mt-1.5 text-meta text-ink-2 tabular-nums">{info}</div>}

      {data.note && !compact && <p className="mt-1.5 line-clamp-2 text-meta leading-snug text-ink-2">{data.note}</p>}

      {id && voting && <VoteButtons targetId={id} size="sm" className={compact ? "mt-2" : "mt-2.5"} />}

      {data.link && (
        <a href={data.link.href} target="_blank" rel="noreferrer" className={clsx("btn btn-secondary btn-sm w-full justify-center", compact ? "mt-2" : "mt-3")}>
          {data.link.label} <ExternalLink size={14} aria-hidden />
        </a>
      )}
      {(onDirections || onDetails || actions) && (
        <div className={clsx("flex flex-wrap gap-1.5", data.link ? "mt-1.5" : compact ? "mt-2" : "mt-3")}>
          {onDirections && (
            <button type="button" onClick={onDirections} className="btn btn-secondary btn-sm">
              <Navigation size={14} /> {t.map.directions}
            </button>
          )}
          {onDetails && (
            <button type="button" onClick={onDetails} className="btn btn-primary btn-sm">
              {detailsLabel ?? t.map.seeDetails} <ArrowRight size={14} />
            </button>
          )}
          {actions}
        </div>
      )}
    </div>
  );
}
