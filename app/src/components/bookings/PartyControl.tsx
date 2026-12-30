/**
 * Who a to-book item is meant to cover (issue #76): "For everyone on it" until a traveler says otherwise, then "For Blair & Casey".
 * "Change who's going" opens the same person chips as the report form; Save keeps that party for the whole group, and "Back to everyone
 * on it" resets it. Queued with Undo (lib/booking-party-write.ts). People are account ids; the chips show names. Travelers only.
 */
import clsx from "clsx";
import { useId, useState } from "react";
import { t } from "@/i18n";
import { noAssistant } from "@/lib/assistant";
import { bookingPartyWrite } from "@/lib/booking-party-write";
import { expectedParty, itemTravelers } from "@/lib/booked";
import { usePeople } from "@/lib/people";
import { explainReadOnly } from "@/lib/read-only";
import { namesOfTokens, useRoster } from "@/lib/roster";
import type { IndexedItem } from "@/lib/items";
import type { TransportLeg } from "@/shared/schema";

export function PartyControl({ entry }: { entry: IndexedItem }) {
  const people = usePeople();
  const roster = useRoster();
  const uid = useId();
  const [editing, setEditing] = useState<string[] | null>(null);
  const [problem, setProblem] = useState(false);
  const everyone = roster.map((p) => p.id ?? p.name);
  const leg = entry.kind === "transport" ? (entry.item as TransportLeg) : undefined;
  // The default: everyone the item is for (a leg's own people, else everyone). The chips offer exactly those.
  const eligible = itemTravelers(leg, everyone);
  const saved = people.state?.booking_parties?.find((p) => p.item_id === entry.id)?.traveler_ids;
  const expected = expectedParty(leg, everyone, saved);
  const isDefault = expected.length === eligible.length && expected.every((id) => eligible.includes(id));
  if (!people.isTraveler || eligible.length < 2) return null;
  const b = t.money.bookings;
  const send = (ids: string[] | null) => {
    if (people.readOnly) {
      explainReadOnly(people, t.prepare.signInBody);
      return;
    }
    void people.write(bookingPartyWrite, { item_id: entry.id, traveler_ids: ids }, { toast: ids ? b.partySaved(namesOfTokens(ids)) : b.partyReset }).catch(() => {});
    setEditing(null);
  };
  const save = () => {
    if (!editing?.length) {
      setProblem(true);
      return;
    }
    const picked = eligible.filter((id) => editing.includes(id));
    // Everyone on it is the default: nothing to keep.
    send(picked.length === eligible.length ? null : picked);
  };

  if (!editing)
    return (
      <div className="flex min-h-11 items-center justify-between gap-3 text-sm text-ink-2">
        <span>{isDefault ? b.partyAll : b.partyFor(namesOfTokens(expected))}</span>
        <button type="button" onClick={() => {
            setProblem(false);
            setEditing(expected.filter((id) => eligible.includes(id)));
          }} className="btn btn-secondary btn-sm shrink-0">
          {b.partyChange}
        </button>
      </div>
    );
  return (
    <section aria-labelledby={`${uid}-h`} className="rounded-xl bg-sunken px-4 py-3">
      <h3 id={`${uid}-h`} className="label">
        {b.partyHeading}
      </h3>
      <div role="group" aria-labelledby={`${uid}-h`} aria-describedby={`${uid}-note`} className="flex flex-wrap gap-1.5">
        {eligible.map((token) => {
          const active = editing.includes(token);
          return (
            <button
              key={token}
              type="button"
              aria-pressed={active}
              onClick={() => {
                setProblem(false);
                setEditing((xs) => (xs ? (active ? xs.filter((x) => x !== token) : [...xs, token]) : xs));
              }}
              className={clsx("chip press", active ? "border-ink bg-ink text-paper" : "bg-paper text-ink-2 hover:border-ink-3")}
            >
              {namesOfTokens([token])[0]}
            </button>
          );
        })}
      </div>
      {problem ? (
        <p id={`${uid}-note`} role="alert" className="mt-1.5 text-xs problem">
          {b.pickSomeone}
        </p>
      ) : (
        <p id={`${uid}-note`} className="mt-1.5 text-xs text-ink-3">
          {noAssistant(people.state?.triage) ? t.byHand.partyHint : b.partyHint}
        </p>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button type="button" onClick={save} className="btn btn-secondary btn-sm">
          {t.common.save}
        </button>
        {!isDefault && (
          <button type="button" onClick={() => send(null)} className="btn btn-ghost btn-sm">
            {b.partyReset}
          </button>
        )}
        <button type="button" onClick={() => setEditing(null)} className="btn btn-ghost btn-sm">
          {t.common.cancel}
        </button>
      </div>
    </section>
  );
}
