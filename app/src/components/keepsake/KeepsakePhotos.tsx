/**
 * Real photos in the Keepsake: a thumbnail grid, and the one viewer for the page. A photo is always a journal photo
 * (/api/journal/photos/<id>): a stop with no real photo shows none, never the plan's stock picture.
 */
import { useState } from "react";
import { JournalPhotoViewer, journalPhotoAlt } from "@/components/family/JournalPhotoViewer";
import { t, useLang } from "@/i18n";
import type { RecapPhoto } from "@/lib/recap";

export interface PhotoViewState {
  list: RecapPhoto[];
  index: number;
}

/** A photo's caption in the reader's language when the author's was translated. */
export function useCaptionOf() {
  const { lang } = useLang();
  return (p: RecapPhoto) => p.post.translated?.[lang]?.captions?.[p.id] ?? p.post.captions?.[p.id];
}

function Thumb({ photo, onOpen, caption, className }: { photo: RecapPhoto; onOpen: (el: HTMLElement) => void; caption?: string; className?: string }) {
  const [broken, setBroken] = useState(false);
  const alt = journalPhotoAlt(caption, photo.post.author, 0, 1);
  if (broken) return null;
  return (
    <figure className="keepsake-photo min-w-0">
      <button type="button" className="press block w-full" aria-label={t.aftertrip.keepsake.openPhoto(alt)} onClick={(e) => onOpen(e.currentTarget)}>
        <img src={`/api/journal/photos/${photo.id}`} alt="" loading="lazy" onError={() => setBroken(true)} className={className ?? "aspect-[4/3] w-full rounded-xl object-cover"} />
      </button>
      {caption && <figcaption className="mt-1 text-xs text-ink-2">{caption}</figcaption>}
    </figure>
  );
}

/** One post's photos, which open the viewer on the list they belong to (the day's, or the whole gallery). */
export function PhotoGrid({ photos, list, open }: { photos: RecapPhoto[]; list: RecapPhoto[]; open: (v: PhotoViewState, from: HTMLElement) => void }) {
  const captionOf = useCaptionOf();
  if (!photos.length) return null;
  return (
    <div className={photos.length === 1 ? "grid" : "grid grid-cols-2 gap-1.5 [&>figure:first-child:nth-last-child(odd)]:col-span-2"}>
      {photos.map((p) => (
        <Thumb key={p.id} photo={p} caption={captionOf(p)} onOpen={(el) => open({ list, index: Math.max(0, list.findIndex((x) => x.id === p.id)) }, el)} />
      ))}
    </div>
  );
}

/** The existing journal viewer, over a list of photos from several posts. */
export function KeepsakeViewer({ view, onChange, onClose }: { view: PhotoViewState | null; onChange: (i: number) => void; onClose: () => void }) {
  const captionOf = useCaptionOf();
  const list = view?.list ?? [];
  const captions: Record<string, string> = {};
  const photoBy: Record<string, string> = {};
  for (const p of list) {
    const c = captionOf(p);
    if (c) captions[p.id] = c;
    const by = p.post.photo_by?.[p.id];
    if (by) photoBy[p.id] = by;
  }
  const current = list[view?.index ?? 0];
  return <JournalPhotoViewer photos={list.map((p) => p.id)} captions={captions} photoBy={photoBy} author={current?.post.author ?? ""} index={view ? view.index : null} onChange={onChange} onClose={onClose} />;
}
