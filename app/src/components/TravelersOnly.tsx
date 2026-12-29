import type { ReactNode } from "react";
import { Link } from "react-router";
import { usePeople } from "@/lib/people";
import { EmptyState } from "./EmptyState";
import { t } from "@/i18n";

/**
 * Pages only the travelers use (bookings, budget, spend, ideas, proposals, family list). A family
 * member who opens one by link sees this instead. The worker already refuses them the data; this
 * just keeps the page from looking broken.
 */
export function TravelersOnly({ children }: { children: ReactNode }) {
  const { isFamily } = usePeople();
  if (!isFamily) return children;
  return (
    <EmptyState
      title={t.shell.travelersOnly.title}
      body={t.shell.travelersOnly.body}
      action={
        <Link to="/itinerary" className="btn btn-primary">
          {t.shell.travelersOnly.seeItinerary}
        </Link>
      }
    />
  );
}
