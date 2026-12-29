import { AlertTriangle, CloudDownload, Check, RotateCw } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { t } from "@/i18n";
import { useConfirmFocus } from "@/lib/confirm-focus";
import { useContent } from "@/lib/content";
import { timeAgo } from "@/lib/dates";
import { inCountry } from "@/lib/geo";
import { photoUrls } from "@/lib/images";
import { useItemIndex } from "@/lib/items";
import { fileUrl, usePeople } from "@/lib/people";
import {
  clearOfflineData,
  clearOfflineTickets,
  keepTicketsOffline,
  lastSaved,
  offlineReady,
  offlineSupported,
  offlineTicketCount,
  saveForOffline,
  setKeepTicketsOffline,
  storageUsedMb,
  tilesFor,
  type AssetGroup,
  type Pt,
  type SavedRecord,
} from "@/lib/offline";
import { toast } from "@/lib/toast";

/** Legs travelled on the ground, whose route between cities is worth having on the map. */
const GROUND = new Set(["hsr", "train", "bus", "car", "boat", "transfer"]);
const GROUP_ORDER: AssetGroup[] = ["content", "private", "documents", "tickets", "tiles", "styles", "sprites", "glyphs", "tilejson", "photos"];

/**
 * Prepare page: "Save for offline" (`bare` drops the card and heading, for inside a folded row). Downloads the plan and the maps around every
 * place we have, so the itinerary, addresses and maps work without a connection.
 * A traveler's trip documents are kept too, without asking (roadmap F.6: they are written for the group to read; a follower never gets them).
 * Tickets are kept too only if the traveler ticks the box (remembered per device),
 * and "Remove offline copy" takes everything off the phone again.
 *
 * The result is checked against the phone's caches (src/lib/offline.ts) and kept: a partial or
 * failed save stays on the card after a reload, with "Retry missing".
 */
export function OfflineCard({ bare = false }: { bare?: boolean } = {}) {
  const index = useItemIndex();
  const people = usePeople();
  const { data } = useContent();
  const points = useMemo(
    // Only what we're likely to visit in the trip's country: not options we only floated, not rejected ones, and not
    // the far end of the flights (a leg's coordinates are its departure point, which can be home).
    () =>
      [...index.values()]
        .filter((i) => i.status !== "rejected" && i.status !== "suggested" && i.lat != null && i.lng != null && inCountry(i.lat, i.lng))
        .map((i) => ({ lat: i.lat!, lng: i.lng! })),
    [index],
  );
  const corridors = useMemo(
    () =>
      (data?.transport ?? [])
        .filter((l) => GROUND.has(l.kind) && l.status !== "rejected" && l.status !== "suggested")
        .flatMap((l): [Pt, Pt][] =>
          l.from_lat != null && l.from_lng != null && l.to_lat != null && l.to_lng != null && inCountry(l.from_lat, l.from_lng) && inCountry(l.to_lat, l.to_lng)
            ? [[{ lat: l.from_lat, lng: l.from_lng }, { lat: l.to_lat, lng: l.to_lng }]]
            : [],
        ),
    [data?.transport],
  );
  const [saved, setSaved] = useState<SavedRecord | null>(lastSaved);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [mb, setMb] = useState<number>();
  const [keepTickets, setKeepTickets] = useState(keepTicketsOffline);
  const [ticketsKept, setTicketsKept] = useState(0);
  const [confirm, setConfirm] = useState<"all" | "tickets" | null>(null);
  const allFocus = useConfirmFocus(confirm === "all");
  const ticketsFocus = useConfirmFocus(confirm === "tickets");
  const saveRef = useRef<HTMLButtonElement>(null);
  const abort = useRef<AbortController | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure storage and kept tickets after each save (saved)
  useEffect(() => {
    storageUsedMb().then(setMb);
    offlineTicketCount().then(setTicketsKept);
    return () => abort.current?.abort();
  }, [saved]);

  if (!offlineSupported()) return null;
  const hasTickets = people.isTraveler && people.attachments.length > 0;
  const withTickets = hasTickets && keepTickets;
  const tileCount = tilesFor(points, corridors).length;

  const run = async (onlyMissing = false) => {
    if (!offlineReady()) {
      toast.error(t.prepare.offline.notReady);
      return;
    }
    abort.current = new AbortController();
    setConfirm(null);
    setProgress({ done: 0, total: 0 });
    try {
      const tickets = withTickets ? people.attachments.map((a) => fileUrl(a.id)) : [];
      const rec = await saveForOffline(
        { points, corridors, tickets, traveler: people.isTraveler, photos: photoUrls(data), onlyMissing, includeDocuments: true },
        (done, total) => setProgress({ done, total }),
        abort.current.signal,
      );
      setSaved(rec);
      if (rec.status === "failed") toast.error(t.prepare.offline.failed);
      else if (rec.status === "partial") toast.error(t.prepare.offline.savedSomeFailed(rec.failed));
      else toast.success(tickets.length ? t.prepare.offline.savedWithTickets : t.prepare.offline.savedDone);
    } catch (e) {
      if (e instanceof Error && e.message === "insufficient-storage") toast.error(t.prepare.offline.noSpace);
      else if (!(e instanceof Error && e.message === "aborted")) toast.error(t.prepare.offline.failed);
      // A stopped save is recorded as partial; show it.
      setSaved(lastSaved());
    } finally {
      setProgress(null);
      abort.current = null;
    }
  };

  const toggleTickets = (on: boolean) => {
    setKeepTickets(on);
    setKeepTicketsOffline(on);
  };

  const remove = async (what: "all" | "tickets") => {
    setConfirm(null);
    try {
      if (what === "all") {
        await clearOfflineData();
        setSaved(null);
        toast.success(t.prepare.offline.removedAll);
        // The button that asked is gone now.
        saveRef.current?.focus({ preventScroll: true });
      } else {
        await clearOfflineTickets();
        setSaved(lastSaved());
        toast.success(t.prepare.offline.removedTickets);
      }
    } catch {
      toast.error(t.prepare.offline.removeFailed);
    }
    offlineTicketCount().then(setTicketsKept);
    storageUsedMb().then(setMb);
  };

  const pct = progress && progress.total ? Math.round((progress.done / progress.total) * 100) : 0;

  return (
    <section aria-label={t.prepare.offline.label} className={bare ? "pb-4" : "card p-4 sm:p-5"}>
      <div className="flex items-start gap-3">
        {!bare && <CloudDownload size={24} className="mt-0.5 shrink-0 text-accent" aria-hidden />}
        <div className="min-w-0 flex-1">
          {!bare && <h2 className="font-semibold text-ink">{t.prepare.offline.title}</h2>}
          <p className="mt-0.5 text-sm text-ink-2">{t.prepare.offline.body(points.length)}</p>
          <div role="status">{saved && !progress && <SavedStatus saved={saved} mb={mb} ticketsKept={ticketsKept} />}</div>
        </div>
      </div>
      {hasTickets && (
        <label className="mt-4 flex cursor-pointer items-start gap-3 rounded-lg bg-sunken p-3 text-sm">
          <input
            type="checkbox"
            checked={keepTickets}
            onChange={(e) => toggleTickets(e.target.checked)}
            disabled={!!progress}
            className="mt-0.5 size-4 shrink-0"
          />
          <span className="min-w-0">
            <span className="font-medium text-ink">{t.prepare.offline.keepTickets}</span>
            <span className="mt-0.5 block text-xs text-ink-2">
              {t.prepare.offline.ticketFiles(people.attachments.length)}
            </span>
          </span>
        </label>
      )}
      {progress ? (
        <div className="mt-4">
          <div className="h-2 overflow-hidden rounded-full bg-sunken" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={t.prepare.offline.saving}>
            <div className="h-full rounded-full bg-accent transition-[width] duration-(--motion-base)" style={{ width: `${pct}%` }} />
          </div>
          <div className="mt-2 flex items-center justify-between text-xs text-ink-3">
            <span>{progress.total ? t.prepare.offline.progress(progress.done, progress.total) : t.prepare.offline.saving}</span>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => abort.current?.abort()}>
              {t.prepare.offline.stop}
            </button>
          </div>
        </div>
      ) : confirm ? (
        <div className="mt-4 flex flex-wrap items-center gap-2 text-sm">
          <span className="text-ink-2">{confirm === "tickets" ? t.prepare.offline.confirmTickets : ticketsKept > 0 ? t.prepare.offline.confirmAllWithTickets : t.prepare.offline.confirmAll}</span>
          <span className="flex items-center gap-1">
            <button ref={confirm === "all" ? allFocus.keepRef : ticketsFocus.keepRef} type="button" onClick={() => setConfirm(null)} className="btn btn-ghost btn-sm">
              {t.prepare.offline.keep}
            </button>
            <button type="button" onClick={() => remove(confirm)} className="btn btn-ghost btn-sm text-accent">
              {t.common.remove}
            </button>
          </span>
        </div>
      ) : (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          {saved?.status === "partial" && (
            <button type="button" onClick={() => run(true)} className="btn btn-primary w-full sm:w-auto">
              <RotateCw size={16} aria-hidden /> {t.prepare.offline.retryMissing}
            </button>
          )}
          <button ref={saveRef} type="button" onClick={() => run()} disabled={!points.length} className="btn btn-secondary w-full sm:w-auto">
            {saved?.status === "failed"
              ? t.prepare.offline.tryAgain
              : saved
                ? t.prepare.offline.update
                : t.prepare.offline.save(Math.max(5, Math.round((tileCount * 110) / 1000 / 10) * 10))}
          </button>
          {(saved || ticketsKept > 0) && (
            <button ref={allFocus.triggerRef} type="button" onClick={() => setConfirm("all")} className="btn btn-ghost btn-sm text-accent">
              {t.prepare.offline.removeCopy}
            </button>
          )}
          {ticketsKept > 0 && (
            <button ref={ticketsFocus.triggerRef} type="button" onClick={() => setConfirm("tickets")} className="btn btn-ghost btn-sm">
              {t.prepare.offline.removeTickets}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

/** The last save, as checked against the phone's caches. A partial or failed save says so until it's fixed. */
function SavedStatus({ saved, mb, ticketsKept }: { saved: SavedRecord; mb?: number; ticketsKept: number }) {
  const ago = timeAgo(saved.at);
  const extras = (
    <>
      {mb != null && <span className="text-ink-3">{t.prepare.offline.aboutMb(mb)}</span>}
      {ticketsKept > 0 && <span className="text-ink-3">{t.prepare.offline.ticketsKept}</span>}
    </>
  );
  if (saved.status === "complete")
    return (
      <p className="mt-2 flex flex-wrap items-center gap-x-1.5 text-xs text-positive">
        <Check size={14} aria-hidden /> {t.prepare.offline.saved(ago)}
        {extras}
      </p>
    );
  if (saved.status === "unverified")
    return (
      <p className="mt-2 text-xs text-ink-3">
        {t.prepare.offline.unverified(ago)}
        {extras}
      </p>
    );
  const missing = GROUP_ORDER.filter((g) => saved.groups[g]?.missing).map((g) => t.prepare.offline.groups[g]);
  return (
    <div className="mt-2 flex items-start gap-1.5 text-xs text-ink-2">
      <AlertTriangle size={14} className="mt-px shrink-0 text-highlight" aria-hidden />
      <span>
        {saved.status === "failed"
          ? t.prepare.offline.statusFailed(ago)
          : saved.interrupted
            ? t.prepare.offline.statusInterrupted(ago)
            : t.prepare.offline.statusPartial(ago, saved.failed, saved.total)}
        {missing.length > 0 && <span className="block text-ink-3">{t.prepare.offline.missingGroups(missing.join(", "))}</span>}
      </span>
    </div>
  );
}
