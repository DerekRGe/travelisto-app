import { useSwitch } from "@/lib/switches";
import clsx from "clsx";
import { MessageCircle, MessageSquareDiff } from "lucide-react";
import { isValidElement, useState, type ReactNode } from "react";
import { t } from "@/i18n";
import { useImage } from "@/lib/images";
import { isBooked } from "@/lib/items";
import { usePeople } from "@/lib/people";
import { useOpenChanges } from "./collab/SuggestChange";
import { JustAdded } from "./explore/JustAdded";
import { IconTile } from "./IconTile";
import { Photo } from "./Photo";
import { DotList, tileFor, useItemLine, type ItemDetailProps } from "./itemView";
import { ItemSheet } from "./ItemSheet";
import { SourceChip } from "./SourceLine";
import { ItemState, itemState } from "./ItemState";
import { bookingState } from "@/lib/left-words";
import { VoteTally } from "./VoteButtons";

export { type CardItem, type Fact, type ItemDetailProps } from "./itemView";

/**
 * A two-line list card for any tracked item. Tapping it opens the item's
 * detail sheet (ItemSheet); nothing expands inline.
 *
 *   Line 1: [photo or tile] name ………………… key number (a price or a date)
 *   Line 2:        type · city (· date)  [one badge]     ★2 👍1 💬1
 *
 * No buttons on the card: you react (★ Top pick / 👍 Yes / 👎 No) in its sheet, and the card shows only the result,
 * the tally on line 2 (your own reaction filled), nothing when nobody has reacted. The state shows once: the list
 * puts it under a "Chosen" city heading and rejected cards are greyed under "Show rejected". A chosen item that needs
 * booking says where its booking stands with the shared status part (To book, Alex is booking, Booked: roadmap D.8), the
 * same words as Bookings and Prepare; `status="always"` puts its state on the face, for lists that mix states.
 *
 *   <ItemCard
 *     item={hotel}                    // any row with id/status/name_en (+ city, reason, source…)
 *     kind="hotel"                    // booking rules + default icon
 *     icon={BedDouble} tone="gold"    // leading tile: what it is
 *     metric="~A$370/night"           // the one number that matters
 *     subtitle="Drum Tower"           // line 2: the type or area
 *     badge={<WarnChip>Heights</WarnChip>}   // at most one: warning > urgent booking > tier
 *     onOpen={() => openSheet(hotel.id)}     // a list (TrackedCollection) owns one shared sheet
 *     selected={openId === hotel.id}
 *     facts={[…]} href="/destinations/westfield"  // used by the card's own sheet (no onOpen)
 *   >
 *     sheet body (price block, pros/cons, notes…)
 *   </ItemCard>
 *
 * Without `onOpen` the card opens its own ItemSheet with the same props. The
 * Chinese name and address never show on the card; they're in the sheet's
 * "Show in Chinese" block. Renders id={item.id} so /hotels#<id> lands on it.
 */
export function ItemCard({
  badge,
  onOpen,
  selected,
  className,
  style,
  ...detail
}: ItemDetailProps & {
  /** One badge on the face. The page picks it: warning > urgent booking > tier. */
  badge?: ReactNode;
  /** Open the shared detail sheet. Without it the card opens its own. */
  onOpen?: () => void;
  /** Ring while its sheet is open. */
  selected?: boolean;
  className?: string;
  style?: React.CSSProperties;
}) {
  const { item, kind, metric, status = "auto" } = detail;
  const people = usePeople();
  const [ownOpen, setOwnOpen] = useState(false);
  const commentCount = people.commentsFor(item.id).length;
  const booked = isBooked(item.status) || people.bookingsFor(item.id).length > 0;
  const changes = useOpenChanges(item.id).length;
  const rejected = item.status === "rejected";
  const line = useItemLine(detail);
  const tile = tileFor(kind, detail.icon, detail.tone);
  const photo = useImage(item.id);
  // Where its booking stands, for a chosen item that is booked or needs booking (a hotel always does).
  const needsBooking = kind === "hotel" || (item as { needs_booking?: string }).needs_booking === "yes";
  const owner = people.itemOwners.get(item.id);
  const state = booked
    ? { state: "booked" as const, words: undefined }
    : item.status === "chosen" && needsBooking
      ? bookingState(!owner?.owner && !owner?.owner_id ? { kind: "nobody" } : people.isMe(owner.owner_id, owner.owner) ? { kind: "me" } : { kind: "other", token: owner.owner_id ?? owner.owner ?? "" }, 0)
      : status === "always"
        ? { state: itemState(item.status), words: undefined }
        : undefined;
  const face = badge;
  const clear = useSwitch("clear-pages");
  // "Book by 3 Feb" (the UrgentChip, the one badge with a `bookBy`) already says it is still to book.
  const saysBook = isValidElement<{ bookBy?: string }>(badge) && !!badge.props.bookBy && state?.state === "toBook";

  return (
    <article id={item.id} style={style} className={clsx("min-w-0 scroll-mt-[calc(10.5rem+env(safe-area-inset-top))] lg:scroll-mt-6", className)}>
      <h3>
        <button
          type="button"
          aria-haspopup="dialog"
          onClick={() => (onOpen ? onOpen() : setOwnOpen(true))}
          className={clsx(
            "card flex w-full items-center gap-3 px-3.5 py-3 text-left transition-[transform,border-color,box-shadow] duration-(--motion-fast) ease-out motion-safe:active:scale-[0.98]",
            "hover:border-line-strong",
            rejected && "bg-transparent shadow-none",
            (selected || ownOpen) && "ring-2 ring-accent/55",
          )}
        >
          {/* Its photo when it has one (data/images.csv), else the icon tile. */}
          {photo ? (
            <Photo photo={photo} icon={tile.icon} tone={tile.tone} className={clsx("size-14 rounded-xl", rejected && "opacity-60 grayscale")} />
          ) : (
            <IconTile icon={tile.icon} tone={tile.tone} className={clsx(rejected && "opacity-60 grayscale")} />
          )}
          <span className="block min-w-0 flex-1">
            <span className="flex items-baseline justify-between gap-3">
              <span className={clsx("line-clamp-2 min-w-0 text-copy leading-snug font-semibold", rejected ? "text-ink-2" : "text-ink")}>{item.name_en}</span>
              {metric && <span className="shrink-0 text-sm whitespace-nowrap tabular-nums text-ink">{metric}</span>}
            </span>
            {/* Wraps: in a narrow column the source and badges drop to a second line before the type and date are cut. */}
            <span className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-meta leading-snug font-normal text-ink-3">
              {line.length > 0 && (
                <span className="min-w-0 truncate">
                  <DotList parts={line} />
                </span>
              )}
              {state && !(clear && saysBook) && <ItemState state={state.state} words={state.words} className="shrink-0" />}
              {/* Added by hand and still being filled in (explore/JustAdded.tsx). */}
              <JustAdded item={item} />
              {/* Who found it is in its sheet: on a list it says the same thing on every card. */}
              {!clear && <SourceChip item={item} className="shrink-0" />}
              {face && <span className="flex shrink-0 items-center">{face}</span>}
              <RowIcons targetId={item.id} comments={commentCount} changes={changes} />
            </span>
          </span>
        </button>
      </h3>
      {!onOpen && <ItemSheet {...detail} open={ownOpen} onClose={() => setOwnOpen(false)} />}
    </article>
  );
}

/** Right end of line 2: a suggested change, the reactions' tally, comments. Icons only; the sheet spells them out. */
function RowIcons({ targetId, comments, changes }: { targetId: string; comments: number; changes: number }) {
  return (
    <span className="ml-auto flex shrink-0 items-center gap-2 empty:hidden">
      {changes > 0 && (
        <span className="inline-flex items-center text-highlight" title={t.explore.card.changeSuggested} role="img" aria-label={t.explore.card.changeSuggested}>
          <MessageSquareDiff size={14} aria-hidden />
        </span>
      )}
      <VoteTally targetId={targetId} />
      {comments > 0 && (
        <span className="inline-flex items-center gap-0.5 text-xs tabular-nums text-ink-3" role="img" aria-label={t.explore.card.comments(comments)}>
          <MessageCircle size={14} aria-hidden />
          {comments}
        </span>
      )}
    </span>
  );
}
