import clsx from "clsx";
import { fmtCutoff } from "@/lib/deadline";
import { cancelDeadline } from "@/shared/deadline";
import { ArrowRight, Check, ChevronLeft, ChevronRight, ExternalLink, LocateFixed, Maximize2, MessageCircle, Navigation, Ticket } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { locale, t } from "@/i18n";
import { iconOnly } from "@/components/ui/iconOnly";
import { fmtDate } from "@/lib/dates";
import { useOpenItemForFeedback } from "@/lib/feedback-item";
import { hasSpot, isBooked, type ItemKind } from "@/lib/items";
import { itemWantsPhoto, useImage } from "@/lib/images";
import { usePeople } from "@/lib/people";
import { itemEditHref } from "@/lib/plan-links";
import { EditPlanLink } from "./planedit/EditPlanLink";
import { Avatar } from "./Avatar";
import { BookingReportDialog } from "./BookingReportDialog";
import { CommentThread } from "./CommentThread";
import { ItemPosts } from "./family/ItemPosts";
import { OpenChanges, SuggestChangeButton } from "./collab/SuggestChange";
import { PlacePhoto } from "./PlacePhoto";
import { SourceLine, sourceTypeOf } from "./SourceLine";
import { Dialog } from "./Dialog";
import { DirectionsSheet, DriverCard, hasDirections } from "./DirectionsSheet";
import { Disclosure } from "./Disclosure";
import { JustAdded } from "./explore/JustAdded";
import { IconTile } from "./IconTile";
import { AddressLine, DotList, tileFor, useItemLine, type CardItem, type Fact, type ItemDetailProps } from "./itemView";
import { StatusBadge } from "./StatusBadge";
import { VoteButtons } from "./VoteButtons";
import { laneOf } from "./StatusTabs";
import { scrollBehavior } from "@/lib/motion";
import { tripSettings } from "@/shared/trip-settings";
import { rosterNames } from "@/lib/roster";

/** Facts shown up front; the rest wait under "More". */
const KEY_FACTS = 4;

/** Previous / next through the list the sheet was opened from. */
export interface SheetNav {
  index: number;
  total: number;
  onPrev?: () => void;
  onNext?: () => void;
}

/** ‹ 3 / 12 › for a sheet's header. Renders nothing for a list of one. */
export function SheetStepper({ nav }: { nav: SheetNav }) {
  if (nav.total < 2) return null;
  return (
    <div className="mr-1 flex items-center gap-1.5" role="group" aria-label={t.explore.sheet.browse}>
      <button type="button" onClick={nav.onPrev} disabled={!nav.onPrev} className="btn btn-ghost size-11 rounded-full p-0" aria-label={t.explore.sheet.previous} title={t.explore.sheet.previousKey} {...iconOnly("previous")}>
        <ChevronLeft size={20} />
      </button>
      <span className="hidden min-w-12 text-center text-xs tabular-nums text-ink-3 sm:inline">
        {nav.index + 1} / {nav.total}
      </span>
      <button type="button" onClick={nav.onNext} disabled={!nav.onNext} className="btn btn-ghost size-11 rounded-full p-0" aria-label={t.explore.sheet.next} title={t.explore.sheet.nextKey} {...iconOnly("next")}>
        <ChevronRight size={20} />
      </button>
    </div>
  );
}

/** ← / → step through the list (not while typing, or while a dialog on top of this one is open). `root` is inside the sheet. */
export function useSheetKeys(open: boolean, nav: SheetNav | undefined, root: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!open || !nav) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
      const own = root.current?.closest("dialog");
      if (!own || (target && target !== document.body && !own.contains(target))) return;
      if (e.key === "ArrowLeft" && nav.onPrev) {
        e.preventDefault();
        nav.onPrev();
      } else if (e.key === "ArrowRight" && nav.onNext) {
        e.preventDefault();
        nav.onNext();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, nav, root]);
}

/** Whether "I booked this" applies: it needs booking (or is the chosen hotel) and nobody has booked it yet. */
export function canBookItem(item: CardItem, kind: ItemKind | undefined, booking: boolean | "auto", reported: number) {
  if (booking !== "auto") return booking;
  if (isBooked(item.status) || item.status === "rejected" || reported > 0) return false;
  return item.needs_booking === "yes" || (kind === "hotel" && item.status === "chosen");
}

/**
 * The detail sheet for one tracked item: a bottom sheet on phones, a
 * right-hand panel on laptops (Dialog variant="side") so the list stays in
 * view. Top to bottom:
 *   0. the item's photo, when it has one
 *   1. type · city · date and the key number (the name is the sheet title); under them, for an option still to
 *      decide, the reactions (★ / 👍 / 👎 toggles with counts, VoteButtons): the only place to react, cards show the tally
 *   2. one action row: "I booked this", Comments, Suggest a change (chosen), Directions, Show on map
 *   3. "Why" in a line, then up to four key facts
 *   4. the page's body (price block, notes, pros/cons)
 *   5. the name and address in large type, each with Copy, and a full-screen card for a driver
 *   6. More: other facts, suggested changes, provenance
 *   7. Comments: the travelers-only thread, opened by the Comments button
 * `nav` adds ‹ › buttons (and ← → keys) to step through the list.
 *
 *   <ItemSheet open={!!item} onClose={close} item={item} kind="hotel" metric={…} facts={…} nav={{ index, total, onPrev, onNext }}>
 *     {body}
 *   </ItemSheet>
 */
export function ItemSheet({
  open,
  onClose,
  nav,
  item,
  kind,
  facts,
  children,
  actions,
  metric,
  votes = true,
  comments = true,
  booking = "auto",
  onLocate,
  href,
  hrefLabel = t.explore.sheet.details,
  status = "auto",
  ...view
}: ItemDetailProps & { open: boolean; onClose: () => void; nav?: SheetNav }) {
  const people = usePeople();
  const root = useRef<HTMLDivElement>(null);
  const [bookingOpen, setBookingOpen] = useState(false);
  const [directionsOpen, setDirectionsOpen] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [driverOpen, setDriverOpen] = useState(false);
  const chatRef = useRef<HTMLElement>(null);
  const line = useItemLine({ item, ...view });
  const photo = useImage(item.id);
  const tile = tileFor(kind, view.icon, view.tone);
  const reports = people.bookingsFor(item.id);
  const commentCount = people.commentsFor(item.id).length;
  const rejected = item.status === "rejected";
  const undecided = laneOf(item.status) === "options";
  const chosen = laneOf(item.status) === "chosen";
  const canBook = canBookItem(item, kind, booking, reports.length);
  const directions = hasDirections(item);
  const shown = (facts ?? []).filter((f) => f.value !== undefined && f.value !== null && f.value !== "" && f.value !== false);
  const keyFacts = shown.slice(0, KEY_FACTS);
  const moreFacts = shown.slice(KEY_FACTS);
  // The name-and-address box: a place you can go to (not a city or a transport leg). Its local-script name when the
  // trip has one (LOCAL_SCRIPT), else the English name; the address only when the row has one.
  const showNameBox = !!(item.name_local || item.address_local) || (!!kind && kind !== "destination" && kind !== "transport");
  const boxTitle = tripSettings().localScript ? t.explore.sheet.showLocalName : t.explore.sheet.nameAndAddress;
  const seal = status !== "never" && (status === "always" || chosen || isBooked(item.status) || rejected);

  // Stepping to another item starts it at the top, with the chat closed.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs per item, reads the DOM only
  useEffect(() => {
    root.current?.parentElement?.scrollTo({ top: 0 });
    setChatOpen(false);
  }, [item.id]);

  // Opening the chat brings it into view.
  useEffect(() => {
    if (chatOpen) chatRef.current?.scrollIntoView({ block: "nearest", behavior: scrollBehavior() });
  }, [chatOpen]);

  useSheetKeys(open, nav, root);
  // The feedback form reads which item is open (the id only, roadmap U.7).
  useOpenItemForFeedback(open ? item.id : null);

  const stepper = nav && <SheetStepper nav={nav} />;

  return (
    <>
      <Dialog open={open} onClose={onClose} title={item.name_en} variant="side" toolbar={stepper}>
        <div ref={root} key={item.id} className="flex flex-col gap-4 pb-2">
          {/* 0. its photo, when there is one (data/images.csv) */}
          {/* A tap gives its credit and "Request a new photo"; a place with none yet offers "Request a photo" (PlacePhoto). */}
          <PlacePhoto itemId={item.id} name={item.name_en} photo={photo} wanted={itemWantsPhoto(kind, item as { id: string; kind?: string })} />

          {/* 1. what it is, where, when, how much; then the reactions, on the sheet's left edge like the buttons below */}
          <div className="grid gap-3">
            <div className="flex items-start gap-3">
              <IconTile icon={tile.icon} tone={tile.tone} />
              <div className="min-w-0 flex-1">
                {line.length > 0 && (
                  <p className="text-sm leading-snug text-ink-2">
                    <DotList parts={line} />
                  </p>
                )}
                {(metric || seal) && (
                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
                    {metric && <span className="text-base font-semibold tabular-nums text-ink">{metric}</span>}
                    {seal && <StatusBadge status={item.status} size="sm" />}
                  </div>
                )}
              </div>
            </div>
            {/* added by hand and still being filled in: said plainly, above the reactions it can already take */}
            <JustAdded item={item} sentence />
            {/* reactions to an option still to decide: three small toggles, the same on every item */}
            {votes && undecided && <VoteButtons targetId={item.id} itemName={item.name_en} />}
          </div>

          {/* 2. one action row */}
          <div className="flex flex-wrap items-center gap-2">
            {canBook && (
              <button type="button" disabled={people.readOnly || !people.online} onClick={() => setBookingOpen(true)} className="btn btn-primary btn-sm">
                <Check size={14} /> {t.common.act.booked}
              </button>
            )}
            {comments && (
              <button type="button" aria-expanded={chatOpen} onClick={() => setChatOpen((o) => !o)} className="btn btn-secondary btn-sm">
                <MessageCircle size={14} aria-hidden /> {t.explore.sheet.comments}
                {commentCount > 0 && <span className="rounded-full bg-sunken px-1.5 text-xs leading-5 tabular-nums text-ink-3">{commentCount}</span>}
              </button>
            )}
            {chosen && (
              <SuggestChangeButton
                targetId={item.id}
                itemName={item.name_en}
                scope={kind === "destination" ? "city" : "item"}
                city={item.city}
                date={(item as { date?: string }).date}
              />
            )}
            {directions && (
              <button type="button" onClick={() => setDirectionsOpen(true)} className="btn btn-secondary btn-sm">
                <Navigation size={14} /> {t.explore.sheet.directions}
              </button>
            )}
            {onLocate && hasSpot(item) && (
              <button type="button" onClick={onLocate} className="btn btn-secondary btn-sm">
                <LocateFixed size={14} /> {t.explore.sheet.showOnMap}
              </button>
            )}
            {href && (
              <Link to={href} className="btn btn-secondary btn-sm">
                {hrefLabel} <ArrowRight size={14} />
              </Link>
            )}
            {actions}
            {kind && <EditPlanLink to={itemEditHref(kind, item.id)} name={item.name_en} />}
          </div>

          {reports.length > 0 && <Reports reports={reports} />}

          {/* 3. why, then the key facts */}
          {(item.reason || keyFacts.length > 0 || sourceTypeOf(item)) && (
            <div className="space-y-3">
              {item.reason && (
                <p className="text-sm leading-snug text-ink-2">
                  <span className={clsx("font-semibold", rejected ? "text-ink" : "text-positive")}>{rejected ? t.explore.sheet.whyNot : t.explore.sheet.why}</span>
                  {item.reason}
                </p>
              )}
              {/* where the idea came from, with its link: not folded away */}
              <SourceLine item={item} showWhy={false} />
              {keyFacts.length > 0 && <Facts facts={keyFacts} />}
            </div>
          )}

          {/* 4. the page's body */}
          {children && <div className="text-sm leading-relaxed text-ink-2">{children}</div>}

          {/* 5. for a driver or a waiter: the name and address in large type, each with Copy, and full screen */}
          {showNameBox && (
            <section aria-label={boxTitle} className="rounded-xl border border-line bg-sunken/60 px-3.5 py-3">
              <div className="flex items-center justify-between gap-3">
                <h3 className="subhead">{boxTitle}</h3>
                <button type="button" onClick={() => setDriverOpen(true)} className="btn btn-ghost btn-sm -my-1 -mr-2 text-ink-2">
                  <Maximize2 size={14} aria-hidden /> {t.explore.sheet.fullScreen}
                </button>
              </div>
              <div className="mt-1 space-y-1">
                <AddressLine address={item.name_local || item.name_en} what="name" large local={!!item.name_local} />
                {item.address_local && <AddressLine address={item.address_local} large />}
              </div>
            </section>
          )}

          {/* 6. everything else */}
          <Disclosure title={t.explore.sheet.more} className="border-t border-line pt-1">
            <div className="space-y-4">
              {moreFacts.length > 0 && <Facts facts={moreFacts} />}
              <OpenChanges targetId={item.id} />
              <Provenance item={item} />
            </div>
          </Disclosure>

          {kind && kind !== "destination" && <ItemPosts itemId={item.id} date={(item as { date?: string }).date} />}

          {/* 7. the chat, opened from the action row */}
          {comments && chatOpen && (
            <section ref={chatRef} aria-label={t.explore.sheet.comments} className="scroll-mt-4 border-t border-line pt-3">
              <h3 className="subhead">{t.explore.sheet.comments}</h3>
              <p className="mb-2 text-xs text-ink-3">{t.collab.comments.audience}</p>
              <CommentThread targetId={item.id} autoFocus />
            </section>
          )}
        </div>
      </Dialog>

      {showNameBox && driverOpen && <DriverCard open={driverOpen} onClose={() => setDriverOpen(false)} place={item} />}
      {directions && directionsOpen && (
        <DirectionsSheet open={directionsOpen} onClose={() => setDirectionsOpen(false)} place={item} onShowOnMap={onLocate} />
      )}
      {canBook && bookingOpen && <BookingReportDialog open={bookingOpen} onClose={() => setBookingOpen(false)} targetId={item.id} itemName={item.name_en} />}
    </>
  );
}

function Facts({ facts }: { facts: Fact[] }) {
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 text-sm">
      {facts.map((f) => (
        <div key={f.label} className={clsx("min-w-0", f.wide && "col-span-2")}>
          <dt className="text-xs font-medium text-ink-3">{f.label}</dt>
          <dd className="mt-0.5 text-ink [overflow-wrap:anywhere]">{f.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Reports({ reports }: { reports: ReturnType<ReturnType<typeof usePeople>["bookingsFor"]> }) {
  return (
    <div className="space-y-1">
      {reports.map((r) => (
        <div key={r.id} className="flex items-center gap-2 rounded-lg bg-positive-soft px-3 py-2 text-sm text-positive">
          <Ticket size={16} className="shrink-0" />
          <span className="min-w-0 [overflow-wrap:anywhere]">
            <span className="font-semibold">{t.explore.sheet.booked(r.user)}</span>
            {r.provider && t.explore.sheet.via(r.provider)}
            {r.confirmation_ref && <span className="font-mono"> · #{r.confirmation_ref}</span>}
            {r.cost != null && ` · ${r.cost.toLocaleString(locale())} ${r.currency ?? ""}`}
            {r.cancel_by && t.explore.sheet.freeCancel(fmtCutoff(cancelDeadline(r, Date.now())!))}
          </span>
        </div>
      ))}
    </div>
  );
}

/** "Suggested by Blair · decided 30 Sep · link" line, under More. Where an idea came from (SourceLine) sits with "Why" above. */
function Provenance({ item }: { item: CardItem }) {
  const typed = !!sourceTypeOf(item);
  const bits: ReactNode[] = [];
  // Rows with no source type (hotels, legs) keep the older wording: only the travelers get a "Suggested by".
  if (!typed && item.suggested_by && rosterNames().includes(item.suggested_by))
    bits.push(
      <span key="by" className="inline-flex items-center gap-1">
        <Avatar name={item.suggested_by} size={16} decorative />
        {t.explore.sheet.suggestedBy(item.suggested_by)}
      </span>,
    );
  if (item.decided_on) bits.push(<span key="on">{item.status === "rejected" ? t.explore.sheet.ruledOut(fmtDate(item.decided_on)) : t.explore.sheet.decidedOn(fmtDate(item.decided_on))}</span>);
  const src = item.source;
  if (!typed && src && /^https?:/.test(src)) bits.push(<ExtLink key="src" href={src} />);
  // The place's own site. A row's `source_url` is its source (SourceLine) unless it has no source type (a hotel's page).
  const link = item.url ?? (typed ? undefined : item.source_url);
  if (link && link !== src) bits.push(<ExtLink key="url" href={link} />);
  if (!bits.length) return null;
  return <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-3">{bits}</div>;
}

function ExtLink({ href }: { href: string }) {
  let host = href;
  try {
    host = new URL(href).hostname.replace(/^www\./, "");
  } catch {
    /* keep raw */
  }
  return (
    <a href={href} target="_blank" rel="noreferrer" className="hit -my-1 inline-flex items-center gap-1 py-1 underline decoration-line-strong underline-offset-2 hover:text-ink">
      {host} <ExternalLink size={12} />
    </a>
  );
}
