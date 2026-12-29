/** Every journal photo, by day or newest first. Tapping one opens the viewer on the whole gallery. */
import { useMemo, useState } from "react";
import { PhotoGrid, type PhotoViewState } from "@/components/keepsake/KeepsakePhotos";
import { Segmented } from "@/components/ui/Segmented";
import { t } from "@/i18n";
import { fmtDay } from "@/lib/dates";
import type { RecapPhoto } from "@/lib/recap";
import type { JournalPost } from "@/shared/api";

type Order = "day" | "newest";

/** Every photo of these posts: by trip day (and the order they were taken in the day), or newest added first. */
export function galleryOrder(posts: readonly JournalPost[], order: Order): RecapPhoto[] {
  const sorted = [...posts].sort((a, b) => (order === "day" ? a.trip_date.localeCompare(b.trip_date) || a.created_at.localeCompare(b.created_at) : b.created_at.localeCompare(a.created_at)));
  return sorted.flatMap((post) => post.photos.map((id) => ({ id, post })));
}

export function KeepsakeGallery({ posts, open }: { posts: readonly JournalPost[]; open: (v: PhotoViewState, from: HTMLElement) => void }) {
  const k = t.aftertrip.keepsake;
  const [order, setOrder] = useState<Order>("day");
  const all = useMemo(() => galleryOrder(posts, order), [posts, order]);
  const groups = useMemo(() => {
    if (order === "newest") return [[null, all] as const];
    const m = new Map<string, RecapPhoto[]>();
    for (const p of all) m.set(p.post.trip_date, [...(m.get(p.post.trip_date) ?? []), p]);
    return [...m];
  }, [all, order]);
  if (all.length === 0) return <p className="text-ink-2">{k.noPhotosAtAll}</p>;
  return (
    <div className="space-y-6">
      <Segmented label={k.photoOrder.label} value={order} onChange={setOrder} options={[{ id: "day", label: k.photoOrder.byDay }, { id: "newest", label: k.photoOrder.newest }]} className="print:hidden" />
      {groups.map(([date, photos]) => (
        <section key={date ?? "all"} aria-label={date ? fmtDay(date) : undefined} className="space-y-2">
          {date && (
            <h3 className="subhead">
              {fmtDay(date)} <span className="font-normal text-ink-3">· {k.photoCount(photos.length)}</span>
            </h3>
          )}
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
            {photos.map((p) => (
              <PhotoGrid key={p.id} photos={[p]} list={all} open={open} />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
