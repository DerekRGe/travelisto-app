import clsx from "clsx";
import { Star, ThumbsDown, ThumbsUp, type LucideIcon } from "lucide-react";
import { t } from "@/i18n";
import { usePeople, type VoteValue } from "@/lib/people";
import { explainReadOnly } from "@/lib/read-only";
import { Avatar } from "./Avatar";

const OPTIONS: { value: VoteValue; key: "firstChoice" | "like" | "notForMe"; icon: LucideIcon; tone: string }[] = [
  { value: 2, key: "firstChoice", icon: Star, tone: "var(--highlight)" },
  { value: 1, key: "like", icon: ThumbsUp, tone: "var(--positive)" },
  { value: -1, key: "notForMe", icon: ThumbsDown, tone: "var(--accent)" },
];
/** The options with their labels in the current language. */
const options = () => OPTIONS.map((o) => ({ ...o, label: t.collab.votes[o.key] }));

/**
 * The one reaction control in the app (an item's sheet, a map pin's card): three small toggles, ★ Top pick, 👍 Yes,
 * 👎 No, each with how many of us chose it and who (initials, overlapping, on every screen size). Outline at rest;
 * your own reaction is filled and tinted (state shown by the fill as well as the colour, and aria-pressed). The
 * visible pill is 32px tall, the touch area 44px (.hit), 8px apart. The names are also in each button's tooltip
 * ("Top pick: Alex, Blair") and accessible name. One reaction per
 * person; tapping yours again clears it (people.vote: saved on the phone first, sent in order, with Undo). No words,
 * headings or rules around it. When the API is read-only a tap explains why instead; a family reader sees nothing.
 *   <VoteButtons targetId={hotel.id} itemName="Gothic Heights Motel" />   // buttons named "Top pick: Gothic Heights Motel"
 */
export function VoteButtons({ targetId, itemName, className }: { targetId: string; itemName?: string; className?: string; /** Ignored: there is one size. */ size?: "sm" | "md" }) {
  const people = usePeople();
  if (people.isFamily) return null;
  const votes = people.votesFor(targetId);
  const mine = people.myVote(targetId);
  return (
    <div className={clsx("flex items-center gap-2", className)} role="group" aria-label={itemName ? t.collab.votes.groupOn(itemName) : t.collab.votes.group}>
      {options().map((o) => {
        const voters = votes.filter((v) => v.value === o.value).map((v) => v.user);
        const active = mine === o.value;
        const Icon = o.icon;
        return (
          <button
            key={o.value}
            type="button"
            aria-disabled={people.readOnly || undefined}
            aria-pressed={active}
            aria-label={`${itemName ? t.collab.votes.on(o.label, itemName) : o.label}${voters.length ? ` (${voters.join(", ")})` : ""}`}
            title={voters.length ? `${o.label}: ${voters.join(", ")}` : o.label}
            onClick={() => (people.readOnly ? explainReadOnly(people, t.collab.approval.offline) : people.vote(targetId, active ? 0 : o.value, { toast: active ? t.people.done.voteCleared : t.people.done.voted }).catch(() => {}))}
            className={clsx(
              "press hit inline-flex h-8 min-w-10 items-center justify-center gap-1 rounded-full border px-2.5 text-sm font-medium tabular-nums",
              "transition-[background-color,border-color,color] duration-(--motion-fast) ease-out",
              active ? "border-transparent" : clsx("border-line text-ink-3", !people.readOnly && "hover:border-line-strong hover:text-ink-2"),
              people.readOnly && "cursor-default",
            )}
            style={active ? { background: `color-mix(in oklab, ${o.tone} 16%, transparent)`, color: o.tone } : undefined}
          >
            <Icon size={16} strokeWidth={2} fill={active ? "currentColor" : "none"} aria-hidden />
            {voters.length > 0 && (
              <>
                <span aria-hidden>{voters.length}</span>
                <span className="ml-0.5 inline-flex" aria-hidden>
                  {voters.map((n, i) => (
                    <Avatar key={n} name={n} size={18} ring decorative className={i > 0 ? "-ml-[3px]" : undefined} />
                  ))}
                </span>
              </>
            )}
          </button>
        );
      })}
    </div>
  );
}

/**
 * The result on a card or a map pin: "★2 👍1 👎1" in the reactions' colours, nothing without reactions (and nothing for a
 * family reader). The viewer's own reaction is the filled icon on a tinted pill, so "have I reacted here?" is a glance.
 * Read out as "Top pick: Alex (you), Blair; Yes: Casey". Reacting is in the item's sheet (VoteButtons).
 *   <VoteTally targetId={hotel.id} />
 */
export function VoteTally({ targetId, className }: { targetId: string; className?: string }) {
  const people = usePeople();
  if (people.isFamily) return null;
  const votes = people.votesFor(targetId);
  if (!votes.length) return null;
  const mine = people.myVote(targetId);
  const me = people.me?.name;
  const parts = options()
    .map((o) => ({ ...o, voters: votes.filter((v) => v.value === o.value).map((v) => v.user), mine: mine === o.value }))
    .filter((o) => o.voters.length);
  const said = (o: (typeof parts)[number]) => `${o.label}: ${o.voters.map((n) => (n === me ? t.collab.votes.you(n) : n)).join(", ")}`;
  return (
    <span className={clsx("inline-flex items-center gap-1 text-xs font-medium tabular-nums", className)} role="img" aria-label={parts.map(said).join("; ")} data-vote-tally>
      {parts.map((o) => (
        <span
          key={o.value}
          className={clsx("inline-flex h-5 items-center gap-0.5 rounded-full", o.mine ? "px-1.5" : "px-0.5")}
          style={{ color: o.tone, background: o.mine ? `color-mix(in oklab, ${o.tone} 16%, transparent)` : undefined }}
          title={said(o)}
          data-mine={o.mine || undefined}
          aria-hidden
        >
          <o.icon size={13} strokeWidth={2.25} fill={o.mine ? "currentColor" : "none"} />
          {o.voters.length}
        </span>
      ))}
    </span>
  );
}
