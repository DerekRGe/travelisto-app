import { t } from "@/i18n";
import type { Ballot } from "@/lib/ballots";
import { usePeople } from "@/lib/people";
import { fmtDay } from "@/lib/dates";
import { tripDayEnd } from "@/shared/deadline";
import { useNow } from "@/lib/clock";
import { cityName, useCities } from "@/lib/items";
import { closeWhen } from "./closeWhen";

/** The result line of a ballot: "Leading: X — 2 top picks", "Decided: X because …", "Closed: X was the favourite". */
export function ballotResult(b: Ballot): string {
  const w = t.collab.ballots;
  if (b.decided) return w.decided(b.decided.name_en, (b.decided.item as { reason?: string }).reason);
  const names = (os: Ballot["options"]) => t.common.list(os.map((o) => o.item.name_en));
  if (!b.open) return b.leader ? w.closedWith(b.leader.item.name_en) : w.closedNone;
  if (b.leader) return w.leading(b.leader.item.name_en, b.leader.firstChoices);
  if (b.tie) return w.tie(names(b.tie));
  return w.none;
}

/** The ballot view of its collection page: only its options (`?ballot=<id>`). */
export function ballotHref(b: Pick<Ballot, "id" | "href">): string {
  return `${b.href}${b.href.includes("?") ? "&" : "?"}ballot=${encodeURIComponent(b.id)}`;
}

/**
 * The top of the ballot view: its question, when it closes, the result, and Show all (back to the whole list).
 *   <BallotHeader ballot={b} onShowAll={() => …} />
 */
export function BallotHeader({ ballot: b, onShowAll }: { ballot: Ballot; onShowAll: () => void }) {
  const people = usePeople();
  const cities = useCities();
  const now = useNow(60_000);
  const w = t.collab.ballots;
  const close = closeWhen(new Date(tripDayEnd(b.closes)).toISOString(), now);
  const mine = b.options.some((o) => people.myVote(o.item.id) !== 0);
  return (
    <section aria-labelledby={`ballot-${b.id}`} data-ballot-view={b.id} className="mt-3 border-b border-line pb-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id={`ballot-${b.id}`} className="font-display text-xl leading-snug font-medium text-ink">
            {w.question(b.kind, b.city ? (b.stay ? `${cityName(cities, b.city).en} · ${b.stay}` : cityName(cities, b.city).en) : undefined)}
          </h2>
          <p className="mt-1 text-copy text-ink-2">
            {b.open ? (close ? w.closesAt(close.at) : null) : w.closedOnDay(fmtDay(b.closes))}
            {" · "}
            {w.options(b.options.length)}
          </p>
          <p className="mt-0.5 text-copy font-medium text-ink">{ballotResult(b)}</p>
          {b.open && !mine && people.me && <p className="text-meta text-ink-3">{w.ask}</p>}
        </div>
        <button type="button" onClick={onShowAll} className="btn btn-ghost btn-sm min-h-11 shrink-0">
          {w.showAll}
        </button>
      </div>
    </section>
  );
}
