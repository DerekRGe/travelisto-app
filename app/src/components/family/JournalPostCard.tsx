import { ChevronRight, MessageCircle, MessageSquare, Trash2 } from "lucide-react";
import { tripSettings } from "@/shared/trip-settings";
import { AddYourPhotos } from "@/components/journal/AddPhotos";
import { JournalText } from "@/components/journal/JournalText";
import { JournalReactions, JournalReplies, useCanRespond } from "@/components/journal/PostResponses";
import { useRef, useState } from "react";
import { Link } from "react-router";
import { Avatar } from "@/components/Avatar";
import { tileFor } from "@/components/itemView";
import { Photo } from "@/components/Photo";
import { JournalPhotoViewer, journalPhotoAlt } from "./JournalPhotoViewer";
import { locale, t, useLang } from "@/i18n";
import { useConfirmFocus } from "@/lib/confirm-focus";
import { clockTime, viewerZone, zonedDate, zoneOffset } from "@/lib/family-time";
import { useImage } from "@/lib/images";
import { itemHref } from "@/lib/items";
import { stopAnchor } from "@/lib/links";
import { moveJournalPostToComment } from "@/lib/journal";
import { useItemLabel } from "@/lib/journal-labels";
import { tripDateOf, postedLater, readerText, useShowOriginal } from "@/lib/journal-social";
import { fmtDay } from "@/lib/dates";
import { usePeople } from "@/lib/people";
import { toast } from "@/lib/toast";
import { journalItemsOf, type JournalItem, type JournalPost } from "@/shared/api";
import { iconOnly } from "@/components/ui/iconOnly";


function postedAt(iso: string) {
  const at = Date.parse(iso);
  const tripLocal = `${zonedDate(at, tripSettings().timeZone, locale(), { weekday: "short", day: "numeric", month: "short" })}, ${clockTime(at, tripSettings().timeZone)}`;
  const mine = viewerZone();
  if (zoneOffset(at, mine) === zoneOffset(at, tripSettings().timeZone)) return t.family.inCountryAt(tripLocal);
  return `${t.family.inCountryAt(tripLocal)} · ${t.family.forYou(`${zonedDate(at, mine, locale(), { weekday: "short" })} ${clockTime(at, mine)}`)}`;
}

/** The plan item a post is about: its photo (or icon), English and Chinese name. */
export function JournalItemLine({ item }: { item: JournalItem }) {
  const photo = useImage(item.id);
  const label = useItemLabel();
  const tile = tileFor(item.kind);
  return (
    <>
      <Photo photo={photo} icon={tile.icon} tone={tile.tone} className="size-11 rounded-lg" />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-semibold text-ink">{label(item)}</span>
        {item.name_local && (
          <span lang={tripSettings().localScript?.lang} className="block truncate font-zh text-sm text-ink-2">
            {item.name_local}
          </span>
        )}
      </span>
    </>
  );
}

/**
 * Travelers open the item. Family have no item pages, so it opens the day at that stop; so does a place, which has
 * no page of its own.
 */
const itemLink = (post: JournalPost, item: JournalItem, isFamily: boolean) => (isFamily || item.kind === "place" ? `/itinerary/${post.trip_date}#${stopAnchor(item.id)}` : itemHref(item.kind, item.id));

const PHOTOS: Record<number, string> = { 1: "", 2: "grid grid-cols-2 gap-1.5" };

/** Each photo's caption in the reader's language (translated unless they asked for originals). */
function useCaptions(post: JournalPost) {
  const { lang } = useLang();
  const [original] = useShowOriginal();
  if (!post.captions) return undefined;
  return Object.fromEntries(Object.entries(post.captions).map(([id, text]) => [id, readerText(text, post.lang, { [lang]: post.translated?.[lang]?.captions?.[id] }, lang, original).text]));
}

/** One photo on the card: opens the viewer, shows its caption (and who added it), and says so plainly if the file won't load. */
function PhotoTile({ post, index, captions, onOpen }: { post: JournalPost; index: number; captions?: Record<string, string>; onOpen: (el: HTMLElement) => void }) {
  const j = t.family.journal;
  const [broken, setBroken] = useState(false);
  const id = post.photos[index];
  const caption = captions?.[id];
  const by = post.photo_by?.[id];
  const alt = journalPhotoAlt(caption, post.author, index, post.photos.length);
  return (
    <div className="min-w-0">
      {broken ? (
        <button type="button" className="grid aspect-[4/3] w-full place-items-center rounded-xl bg-sunken text-center text-xs text-ink-2" onClick={() => setBroken(false)}>
          {j.photoUnavailable} {j.retry}
        </button>
      ) : (
        <button type="button" className="press block w-full" aria-label={j.viewPhoto(alt)} onClick={(e) => onOpen(e.currentTarget)}>
          <img src={`/api/journal/photos/${id}`} alt="" loading="lazy" onError={() => setBroken(true)} className="aspect-[4/3] w-full rounded-xl object-cover" />
        </button>
      )}
      {caption && (
        <p aria-hidden className="mt-1 text-xs text-ink-2">
          {caption}
        </p>
      )}
      {by && <p className="mt-0.5 text-xs text-ink-3">{t.journal.photoBy(by)}</p>}
    </div>
  );
}

/**
 * "Move to comments" for a post that should have been a comment: the author's (or the admin's) post about a plan item,
 * with no photos (comments have none). Returns the handler, or undefined where it doesn't apply.
 *   const moveFor = useMoveToComment();
 *   <JournalPostCard post={p} onMoveToComment={moveFor(p)} />
 */
export function useMoveToComment() {
  const { me, isFamily, readOnly, online, refresh } = usePeople();
  return (post: JournalPost) => {
    // A comment lives on one item, so a post about several stays a post (the server refuses it too).
    if (readOnly || !online || isFamily || journalItemsOf(post).length !== 1 || post.photos.length > 0 || !(post.mine || me?.admin)) return undefined;
    return async () => {
      try {
        await moveJournalPostToComment(post.id);
        toast.success(t.family.journal.moved);
        // The new comment arrives with the shared state.
        void refresh().catch(() => {});
      } catch {
        toast.error(t.family.journal.moveFailed);
      }
    };
  };
}

export function JournalPostCard({
  post,
  onDelete,
  onMoveToComment,
  onItem,
  showDay,
  isNew,
  onRemovePhoto,
}: {
  post: JournalPost;
  onDelete?: () => void;
  onMoveToComment?: () => void;
  /** The item this card already sits on (its sheet or stop): only the post's other items are linked. */
  onItem?: string;
  /** Say which day it's about (the Latest order, where posts aren't under their day). */
  showDay?: boolean;
  /** Added since the reader's last visit. */
  isNew?: boolean;
  /** Remove one of the photos this person may remove (post.removable). */
  onRemovePhoto?: (photoId: string) => void;
}) {
  const { isFamily } = usePeople();
  const all = journalItemsOf(post);
  const others = onItem ? all.filter((x) => x.id !== onItem) : all;
  const [confirm, setConfirm] = useState<"delete" | "move" | null>(null);
  const { triggerRef, keepRef, land } = useConfirmFocus(confirm === "delete");
  const moveFocus = useConfirmFocus(confirm === "move");
  const j = t.family.journal;
  const [viewing, setViewing] = useState<number | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const tags = [!all.length && post.kind && j.kinds[post.kind], post.travelers_only && j.travelersOnlyTag].filter(Boolean);
  const captions = useCaptions(post);
  const responder = useCanRespond();
  const late = postedLater(post);
  const [times, setTimes] = useState(false);
  const [replying, setReplying] = useState(false);
  // One meta line: the day it's about (when that isn't obvious) and when it was posted. Both clocks behind a tap.
  const posted = late > 0 ? t.journal.postedOn(fmtDay(tripDateOf(post.created_at))) : t.journal.postedAtTime(clockTime(Date.parse(post.created_at), tripSettings().timeZone));
  const when = [showDay && t.journal.about(fmtDay(post.trip_date)), posted].filter(Boolean).join(" · ");
  const full = postedAt(post.created_at);
  return (
    <article className="card space-y-3 p-4">
      <div className="flex items-start gap-2.5">
        <Avatar name={post.author} size={32} decorative />
        <div className="min-w-0 flex-1">
          <div className="text-sm text-ink-3">
            <span className="font-semibold text-ink">{post.author}</span>
            {tags.map((x) => ` · ${x}`)}
            {isNew && <span className="ml-1.5 text-xs font-semibold text-accent">{t.journal.newTag}</span>}
          </div>
          <button type="button" className="hit text-left text-xs text-ink-3 hover:text-ink-2" title={full} aria-expanded={times} aria-label={`${when}. ${t.journal.showTimes}`} onClick={() => setTimes((v) => !v)}>
            {when}
          </button>
          {times && <p className="text-xs text-ink-3">{full}</p>}
        </div>
        {onMoveToComment && !confirm && (
          <button ref={moveFocus.triggerRef} type="button" className="btn btn-ghost btn-sm -my-1" onClick={() => setConfirm("move")}>
            <MessageCircle size={16} aria-hidden /> {j.moveToComments}
          </button>
        )}
        {onDelete && !confirm && (
          <button ref={triggerRef} type="button" className="btn btn-ghost hit -my-1 size-9 p-0" aria-label={j.delete} title={j.delete} {...iconOnly("remove")} onClick={() => setConfirm("delete")}>
            <Trash2 size={16} aria-hidden />
          </button>
        )}
      </div>
      {onMoveToComment && confirm === "move" && (
        <div className="flex flex-wrap items-center justify-end gap-2 text-sm text-ink-2">
          <span className="mr-auto">{j.moveAsk}</span>
          <button ref={moveFocus.keepRef} type="button" className="btn btn-secondary btn-sm" onClick={() => setConfirm(null)}>
            {t.common.cancel}
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => {
              moveFocus.land();
              setConfirm(null);
              onMoveToComment();
            }}
          >
            {j.move}
          </button>
        </div>
      )}
      {onDelete && confirm === "delete" && (
        <div className="flex flex-wrap items-center justify-end gap-2 text-sm text-ink-2">
          <span className="mr-auto">{j.deleteAsk}</span>
          <button ref={keepRef} type="button" className="btn btn-secondary btn-sm" onClick={() => setConfirm(null)}>
            {t.common.cancel}
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => {
              land();
              onDelete();
            }}
          >
            {j.delete}
          </button>
        </div>
      )}
      {others.length > 0 && (
        <div>
          {others.length < all.length && <p className="subhead mb-1.5">{j.alsoAbout}</p>}
          <ul aria-label={j.linkedLabel} className="space-y-1.5">
            {others.map((item) => (
              <li key={item.id}>
                <Link to={itemLink(post, item, isFamily)} className="press flex items-center gap-3 rounded-xl bg-sunken/70 p-2 pr-3">
                  <JournalItemLine item={item} />
                  <ChevronRight size={16} className="shrink-0 text-ink-3" aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
      {post.photos.length > 0 && (
        <div className={PHOTOS[post.photos.length] ?? "grid grid-cols-2 gap-1.5 [&>div:first-child:nth-last-child(odd)]:col-span-2"}>
          {post.photos.map((p, i) => (
            <PhotoTile
              key={p}
              post={post}
              index={i}
              captions={captions}
              onOpen={(el) => {
                opener.current = el;
                setViewing(i);
              }}
            />
          ))}
        </div>
      )}
      <JournalText text={post.body} lang={post.lang} translations={{ en: post.translated?.en?.body, "es-MX": post.translated?.["es-MX"]?.body }} />
      {(responder || post.reactions?.length || post.replies?.length) && (
        <div className="space-y-3 border-t border-line pt-3">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-2">
            <JournalReactions post={post} />
            {responder && !replying && (
              <button type="button" className="btn btn-ghost btn-sm hit" aria-label={t.journal.replyTo(post.author)} onClick={() => setReplying(true)}>
                <MessageSquare size={15} aria-hidden /> {t.journal.reply}
              </button>
            )}
            <AddYourPhotos post={post} />
          </div>
          <JournalReplies post={post} open={replying} onClose={() => setReplying(false)} />
        </div>
      )}
      {post.photos.length > 0 && (
        <JournalPhotoViewer
          photos={post.photos}
          captions={captions}
          author={post.author}
          photoBy={post.photo_by}
          removable={onRemovePhoto ? post.removable : undefined}
          onRemove={onRemovePhoto}
          index={viewing}
          onChange={setViewing}
          onClose={() => {
            setViewing(null);
            // Back to the photo that was opened, also when it's no longer in the tab order Dialog remembers.
            setTimeout(() => opener.current?.focus(), 0);
          }}
        />
      )}
    </article>
  );
}
