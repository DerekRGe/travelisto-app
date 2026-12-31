import { Mountain } from "lucide-react";
import type { Tone } from "@/components/IconTile";
import { useMemo } from "react";
import { FeatureScaffold } from "@/components/FeatureScaffold";
import { QuickAddButton } from "@/components/explore/QuickAdd";
import { TrackedCollection, type Facet } from "@/components/TrackedCollection";
import { BookingNote, DayLink, hasPrice, HeightsChip, isUrgent, PriceMetric, UrgentChip, WarnChip } from "@/components/explore/chips";
import { EXP_KIND_ORDER, EXP_KINDS, type ExpKind } from "@/components/explore/kinds";
import { PhotosLink } from "@/components/explore/LookLinks";
import { useContent } from "@/lib/content";
import { fmtDate, weekday } from "@/lib/dates";
import { isBooked, isDecided } from "@/lib/items";
import { useMoney } from "@/lib/currency";
import { usePeople } from "@/lib/people";
import { parseEstimate } from "@/lib/quotes";
import { PriceBlock } from "@/components/quotes/PriceBlock";
import type { Experience } from "@/shared/schema";
import { t } from "@/i18n";

/** "Where" chips for a price quote (the last one is "Other"). */
/** Saved in English; AddQuoteDialog shows each chip in the reader's language (t.money.sources). */
const EXP_SOURCES = ["Operator direct", "Viator", "GetYourGuide", "Other"];
const FIXED_PRICE_KINDS: Experience["kind"][] = ["tour", "driver", "ticket", "show"];
/** Things with a fixed price we'd pay up front: tours, drivers, tickets, shows, anything to book or with a price. Free sights don't. */
const quotable = (e: Experience) =>
  e.status !== "rejected" &&
  !/^\s*free\b/i.test(e.price_local_pp ?? "") &&
  (FIXED_PRICE_KINDS.includes(e.kind) || e.needs_booking === "yes" || !!parseEstimate(e.price_local_pp, "per_person"));
const basisFor = (e: Experience) => (e.kind === "driver" ? ("total" as const) : ("per_person" as const));
/** Leading-tile colour per kind (the icon and the singular label come from EXP_KINDS). */
const KIND_TONE: Record<ExpKind, Tone> = { sight: "gold", tour: "blue", ticket: "clay", show: "plum", activity: "teal", driver: "sand" };

export default function ExperiencesPage() {
  const { data } = useContent();
  const people = usePeople();
  const money = useMoney();
  const all = data?.experiences ?? [];
  // Type, in the filter sheet (?kind=).
  const facets = useMemo<Facet<Experience>[]>(
    () => [
      {
        param: "kind",
        label: t.explore.experiences.type,
        options: EXP_KIND_ORDER.map((k) => {
          const I = EXP_KINDS[k].icon;
          return { id: k, label: EXP_KINDS[k].label, icon: <I size={14} aria-hidden /> };
        }),
        match: (e, k) => e.kind === (k as ExpKind),
      },
    ],
    [],
  );

  return (
    <FeatureScaffold group="experiences" phoneLede="hide" actions={<QuickAddButton collection="experiences" />} about={t.explore.experiences.lede}>
      <TrackedCollection
        items={all}
        kind="experience"
        facets={facets}
        sort={(a, b) => (a.date ?? "9999").localeCompare(b.date ?? "9999") || (a.start_time ?? "").localeCompare(b.start_time ?? "")}
        icon={(e) => ({ icon: EXP_KINDS[e.kind].icon, tone: KIND_TONE[e.kind] })}
        // One number: the price ("Free", a quote or the estimate); the date moves to line 2. No price at all: the date.
        metric={(e) => (hasPrice(e.price_local_pp) || people.latestQuote(e.id) ? <PriceMetric targetId={e.id} price={e.price_local_pp} basis={basisFor(e)} /> : e.date && fmtDate(e.date))}
        when={(e) => (hasPrice(e.price_local_pp) || people.latestQuote(e.id)) && e.date && `${weekday(e.date)} ${fmtDate(e.date)}`}
        subtitle={(e) => EXP_KINDS[e.kind].one}
        // One badge: heights first, else an urgent booking. "To book" is in the sheet, not on every card.
        badge={(e) =>
          e.heights_note ? (
            <WarnChip icon={<Mountain size={12} aria-hidden />}>{t.explore.heights}</WarnChip>
          ) : (
            isDecided(e.status) &&
            e.needs_booking === "yes" &&
            isUrgent(e.book_by, { booked: isBooked(e.status) || people.bookingsFor(e.id).length > 0, opens: e.booking_opens }) && <UrgentChip bookBy={e.book_by!} />
          )
        }
        facts={(e) => [
          { label: t.explore.experiences.planned, value: e.date && <DayLink date={e.date} time={e.start_time} /> },
          { label: t.explore.experiences.takes, value: e.duration },
          // The price block covers anything quotable; spell out free-text prices ("free grounds; ~50 temple") otherwise.
          { label: t.explore.experiences.price, value: !(quotable(e) || people.quotesFor(e.id).length > 0) && money.text(e.price_local_pp), wide: true },
          { label: t.explore.experiences.provider, value: e.provider, wide: true },
        ]}
        // A driver is a car; everything else is worth seeing before we pick it.
        actions={(e) => e.kind !== "driver" && <PhotosLink item={e} />}
        body={(e) => (
          <div className="space-y-2">
            {(quotable(e) || people.quotesFor(e.id).length > 0) && (
              <PriceBlock
                targetId={e.id}
                itemName={e.name_en}
                estimate={parseEstimate(e.price_local_pp, "per_person")}
                defaultBasis={basisFor(e)}
                sources={EXP_SOURCES}
                context={[e.date && `${weekday(e.date)} ${fmtDate(e.date)}`, e.provider, t.explore.experiences.allOfUs].filter(Boolean).join(" · ")}
              />
            )}
            <BookingNote
              needsBooking={e.needs_booking}
              bookingOpens={e.booking_opens}
              bookBy={e.book_by}
              confirmationRef={[...people.bookingsFor(e.id)].reverse().find((r) => r.confirmation_ref?.trim())?.confirmation_ref ?? undefined}
              booked={isBooked(e.status)}
              compact
            />
            {e.heights_note && <HeightsChip note={e.heights_note} />}
            {e.notes && <p>{e.notes}</p>}
          </div>
        )}
        emptyHint={t.explore.experiences.emptyHint}
      />
    </FeatureScaffold>
  );
}
