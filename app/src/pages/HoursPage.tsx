/**
 * Unavailable hours, all on one page (/itinerary/hours, decided 2026-12-09): every block of the trip grouped by day in date order,
 * each day leading into its itinerary page, with add (one day or several at once), change and remove for those allowed
 * (components/itinerary/Availability.tsx). Travelers only (the route's `travelersPage`; the Worker never sends a follower the hours),
 * and only on a trip that has them turned on: otherwise the address goes back to the itinerary.
 *
 * Reached from the itinerary (HoursLink) and from a day's hours (DayHours). Its Back is the itinerary's (app/nav.ts backFor).
 */
import { ChevronRight } from "lucide-react";
import { useState } from "react";
import { Link, Navigate } from "react-router";
import { Back } from "@/components/Back";
import { EmptyState } from "@/components/EmptyState";
import { AddHoursButton, BlockRow, HoursForm, useHours, zoneNote } from "@/components/itinerary/Availability";
import { PageHeader } from "@/components/PageHeader";
import { t } from "@/i18n";
import { fmtDay, relDays } from "@/lib/dates";
import { usePeople } from "@/lib/people";
import { useToday } from "@/lib/clock";
import { type Availability, byDay } from "@/shared/availability";
import { tripSettings } from "@/shared/trip-settings";

export default function HoursPage() {
  const h = useHours();
  const people = usePeople();
  const today = useToday();
  const [form, setForm] = useState<{ edit?: Availability } | null>(null);
  // Off for this trip (or not a traveler, once that is known): no page here.
  if (!h.shown) return people.connection === "loading" ? <PageHeader title={t.availability.title} /> : <Navigate to="/itinerary" replace />;
  const days = byDay(h.blocks);
  const zone = zoneNote(tripSettings().dates.start, "", "").trip;

  return (
    <div className="max-w-2xl">
      <Back inPage className="btn btn-secondary btn-sm mb-3 min-h-11" />
      <PageHeader title={t.availability.title} about={t.availability.lede} actions={h.canWrite && <AddHoursButton onClick={() => setForm({})} />} />
      <p className="-mt-2 mb-6 text-meta text-ink-2" data-testid="hours-zone">
        {zone}
      </p>
      {days.length === 0 ? (
        <EmptyState compact title={t.availability.empty} body={t.availability.emptyBody} action={h.canWrite && <AddHoursButton onClick={() => setForm({})} />} />
      ) : (
        <div className="grid gap-6">
          {days.map(({ date, blocks }) => (
            <section key={date} aria-labelledby={`hours-${date}`} data-hours-day={date}>
              <h2 id={`hours-${date}`} className="mb-2 text-copy font-semibold text-ink">
                <Link to={`/itinerary/${date}`} className="hit group inline-flex items-center gap-1.5 hover:underline" aria-label={`${t.availability.openDay(fmtDay(date))}`}>
                  {fmtDay(date)}
                  <span className="font-normal text-ink-3">· {relDays(date, today)}</span>
                  <ChevronRight size={16} aria-hidden className="text-ink-3 transition-transform duration-(--motion-fast) group-hover:translate-x-0.5" />
                </Link>
              </h2>
              <ul className="divide-y divide-line overflow-hidden rounded-2xl border border-(--card-edge) bg-card">
                {blocks.map((b) => (
                  <BlockRow key={b.id} block={b} onEdit={(edit) => setForm({ edit })} />
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
      {form && <HoursForm edit={form.edit} onClose={() => setForm(null)} />}
    </div>
  );
}
