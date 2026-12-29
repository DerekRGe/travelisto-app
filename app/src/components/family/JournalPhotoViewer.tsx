/** A journal photo at full size. Arrows or a swipe change photo; Esc, the close button or a tap outside end it. */
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Dialog } from "@/components/Dialog";
import { t } from "@/i18n";

export function journalPhotoAlt(caption: string | undefined, author: string, index: number, total: number) {
  return caption ?? t.family.journal.photoAlt(author, index + 1, total);
}

const SWIPE_PX = 50;

export function JournalPhotoViewer({
  photos,
  captions,
  author,
  index,
  onChange,
  onClose,
  photoBy,
  removable,
  onRemove,
}: {
  photos: string[];
  captions?: Record<string, string>;
  author: string;
  index: number | null;
  onChange: (i: number) => void;
  onClose: () => void;
  /** Who added each photo the author didn't (shared entries). */
  photoBy?: Record<string, string>;
  /** Photos this person may remove, and how. */
  removable?: string[];
  onRemove?: (id: string) => void;
}) {
  const [asking, setAsking] = useState<string | null>(null);
  const j = t.family.journal;
  const [broken, setBroken] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const start = useRef<number | null>(null);
  const shown = useRef(0);
  if (index !== null) shown.current = index;
  const at = shown.current;
  const go = (i: number) => {
    if (i >= 0 && i < photos.length) onChange(i);
  };
  const open = index !== null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the listener follows the photo on screen
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowLeft") go(at - 1);
      if (e.key === "ArrowRight") go(at + 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, at, photos.length]);
  const id = photos[at];
  const caption = captions?.[id];
  const alt = journalPhotoAlt(caption, author, at, photos.length);
  return (
    <Dialog open={open} onClose={onClose} title={j.photoOf(at + 1, photos.length)}>
      <figure
        className="space-y-3"
        onTouchStart={(e) => {
          start.current = e.touches[0].clientX;
        }}
        onTouchEnd={(e) => {
          if (start.current === null) return;
          const moved = e.changedTouches[0].clientX - start.current;
          start.current = null;
          if (moved <= -SWIPE_PX) go(at + 1);
          else if (moved >= SWIPE_PX) go(at - 1);
        }}
      >
        {broken === id ? (
          <div className="grid h-48 place-items-center content-center gap-2 rounded-xl bg-sunken text-sm text-ink-2">
            <p>{j.photoUnavailable}</p>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                setBroken(null);
                setAttempt((a) => a + 1);
              }}
            >
              {j.retry}
            </button>
          </div>
        ) : (
          <img key={`${id}-${attempt}`} src={`/api/journal/photos/${id}`} alt={alt} onError={() => setBroken(id)} className="mx-auto max-h-[70dvh] w-auto max-w-full rounded-xl object-contain" />
        )}
        {open && (
          <p className="sr-only" aria-live="polite">
            {`${j.photoOf(at + 1, photos.length)}. ${alt}`}
          </p>
        )}
        {caption && (
          <figcaption aria-hidden className="text-sm text-ink-2">
            {caption}
          </figcaption>
        )}
        {photoBy?.[id] && <p className="text-xs text-ink-3">{t.journal.photoBy(photoBy[id])}</p>}
        {onRemove && removable?.includes(id) && (
          <div className="flex flex-wrap items-center justify-end gap-2 text-sm text-ink-2">
            {asking === id ? (
              <>
                <span className="mr-auto">{t.journal.removePhotoAsk}</span>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setAsking(null)}>
                  {t.common.cancel}
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => {
                    setAsking(null);
                    onRemove(id);
                    onClose();
                  }}
                >
                  {t.journal.removePhoto}
                </button>
              </>
            ) : (
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAsking(id)}>
                {t.journal.removePhoto}
              </button>
            )}
          </div>
        )}
        {photos.length > 1 && (
          <div className="flex justify-between gap-2">
            <button type="button" className="btn btn-secondary btn-sm aria-disabled:opacity-50" aria-disabled={at === 0} onClick={() => go(at - 1)}>
              <ChevronLeft size={16} aria-hidden /> {j.previousPhoto}
            </button>
            <button type="button" className="btn btn-secondary btn-sm aria-disabled:opacity-50" aria-disabled={at === photos.length - 1} onClick={() => go(at + 1)}>
              {j.nextPhoto} <ChevronRight size={16} aria-hidden />
            </button>
          </div>
        )}
      </figure>
    </Dialog>
  );
}
