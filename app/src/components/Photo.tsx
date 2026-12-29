import clsx from "clsx";
import { Info, type LucideIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { t } from "@/i18n";
import { onWake } from "@/lib/clock";
import { isPhone, saveData, type Photo as PhotoInfo } from "@/lib/images";
import { HeroArt } from "./Motif";
import type { Tone } from "./IconTile";

/** When each address last failed. A failure may be a blip, so it only holds for a minute; a photo that's really missing costs one request a minute at most, and only on a remount or wake. */
const failedAt = new Map<string, number>();
const RETRY_AFTER_MS = 60_000;
const blocked = (u: string) => {
  const at = failedAt.get(u);
  return at != null && Date.now() - at < RETRY_AFTER_MS;
};
if (typeof window !== "undefined") window.addEventListener("online", () => failedAt.clear());

const photoSources = (photo: PhotoInfo | undefined, size: "thumb" | "full") =>
  !photo ? [] : saveData() || size === "thumb" ? [photo.thumb] : isPhone() ? [photo.medium, photo.full] : [photo.full, photo.medium];

/** Every size of this photo has failed, however long ago. */
export const photoMissing = (photo: PhotoInfo, size: "thumb" | "full") => photoSources(photo, size).every((u) => failedAt.has(u));

/** Tries a missing photo again out of sight, once its wait is over. True if it loads now, so a folded space only opens for a real photo. */
export async function probePhoto(photo: PhotoInfo, size: "thumb" | "full"): Promise<boolean> {
  for (const u of photoSources(photo, size)) {
    if (blocked(u)) continue;
    failedAt.set(u, Date.now()); // also stops a second copy of this photo probing at the same time
    const ok = await new Promise<boolean>((done) => {
      const img = new Image();
      img.onload = () => done(true);
      img.onerror = () => done(false);
      img.src = u;
    });
    if (ok) {
      failedAt.delete(u);
      return true;
    }
    failedAt.set(u, Date.now());
  }
  return false;
}

/**
 * An item's photo, or a tinted tile with its icon when there is none (or it fails to load,
 * e.g. offline before it was saved). Size and shape come from `className`.
 *   <Photo photo={useImage(id)} icon={Landmark} tone="teal" className="size-20 rounded-xl" />
 *   <Photo photo={img} size="full" className="aspect-[16/9] w-full rounded-2xl" />
 */
export function Photo({
  photo,
  size = "thumb",
  icon: Icon,
  tone = "sand",
  alt = "",
  priority = false,
  className,
  fallback,
  onUnavailable,
}: {
  photo?: PhotoInfo;
  size?: "thumb" | "full";
  icon?: LucideIcon;
  tone?: Tone;
  alt?: string;
  /** Above the fold (a hero): load at once instead of lazily. */
  priority?: boolean;
  className?: string;
  /** What to show instead when there's no photo; null for nothing. By default the icon, or a quiet cloud. */
  fallback?: ReactNode;
  /** Every size has failed to load. */
  onUnavailable?: () => void;
}) {
  // Low-data mode: the small version even where a big one was asked for (object-cover crops it to fit).
  // A big photo falls back to its other size: a copy saved offline, or one not uploaded yet, may only exist in that one.
  const urls = photoSources(photo, size);
  const [, retry] = useState(0);
  const src = urls.find((u) => !blocked(u));
  const [loaded, setLoaded] = useState<string>();
  // A cached image can finish before its onLoad listener is attached and never fire it; check on mount.
  const img = useRef<HTMLImageElement>(null);
  useLayoutEffect(() => {
    const el = img.current;
    if (src && el?.complete && el.naturalWidth > 0) setLoaded(src);
  }, [src]);
  // Back online or back in view: try again anything whose wait is over.
  useEffect(() => {
    const again = () => retry((n) => n + 1);
    window.addEventListener("online", again);
    const stopWake = onWake(again);
    return () => {
      window.removeEventListener("online", again);
      stopWake();
    };
  }, []);
  const style = { "--tone": `var(--tone-${tone})` } as React.CSSProperties;
  if (!src) {
    if (fallback === null) return null;
    return (
      <span
        className={clsx("grid shrink-0 place-items-center overflow-hidden", className)}
        style={{ ...style, color: "color-mix(in oklab, var(--tone) 88%, var(--ink))", background: "color-mix(in oklab, var(--tone) 14%, var(--card))" }}
        {...(alt ? { role: "img", "aria-label": alt } : { "aria-hidden": true })}
      >
        {fallback ?? (Icon ? <Icon size={size === "full" ? 36 : 19} strokeWidth={1.9} /> : <HeroArt className="w-1/2 max-w-24 opacity-45" />)}
      </span>
    );
  }
  return (
    <span className={clsx("block shrink-0 overflow-hidden bg-sunken", className)} style={style}>
      <img
        ref={img}
        src={src}
        alt={alt}
        loading={priority ? "eager" : "lazy"}
        fetchPriority={priority ? "high" : "auto"}
        decoding="async"
        onLoad={() => setLoaded(src)}
        onError={() => {
          failedAt.set(src, Date.now());
          if (urls.every(blocked)) onUnavailable?.();
          retry((n) => n + 1);
        }}
        className={clsx("size-full object-cover transition-opacity duration-(--motion-slow)", loaded === src ? "opacity-100" : "opacity-0")}
      />
    </span>
  );
}

/** Whether a photo has a credit to show: its own, its licence, or the person who uploaded it (roadmap O.9). */
export const hasCredit = <P extends Pick<PhotoInfo, "credit" | "license" | "uploaded_by">>(photo: P | undefined): photo is P => !!(photo?.credit || photo?.license || photo?.uploaded_by);

/**
 * "Photo: Jane Doe" linked to its source, its licence linked to the licence text, and what we changed. A photo a traveler uploaded is
 * credited to them by name (`uploaded_by` is a name by the time it is shown: lib/plan-people.ts, shared/family-plan.ts). All text comes
 * with the plan, so it works offline.
 */
export function PhotoCredit({ photo, className }: { photo?: PhotoInfo; className?: string }) {
  if (!hasCredit(photo)) return null;
  const link = "hit -my-1 py-1 underline-offset-2 hover:text-ink-2 hover:underline";
  const credit = photo.credit || (photo.uploaded_by ? t.common.photoUploadedBy(photo.uploaded_by) : undefined);
  const name = [credit, photo.title && `“${photo.title}”`].filter(Boolean).join(" · ");
  return (
    <p className={clsx("text-xs text-ink-3", className)}>
      {name &&
        (photo.source_url ? (
          <a href={photo.source_url} target="_blank" rel="noreferrer" className={link}>
            {name}
          </a>
        ) : (
          name
        ))}
      {photo.license && (
        <>
          {name && " · "}
          {photo.license_url ? (
            <a href={photo.license_url} target="_blank" rel="noreferrer" className={link}>
              {photo.license}
            </a>
          ) : (
            photo.license
          )}
        </>
      )}
      {photo.modifications && !photo.uploaded_by && ` · ${t.common.photoAdapted}`}
    </p>
  );
}

/** Credits folded behind a link, for photos too small to carry them. Sits outside any link of its own, so it opens without navigating. */
export function PhotoCredits({ photos, className }: { photos: PhotoInfo[]; className?: string }) {
  const credited = photos.filter(hasCredit);
  if (!credited.length) return null;
  return (
    <details className={clsx("text-xs text-ink-3", className)}>
      <summary className="-my-1 w-fit cursor-pointer py-1 hover:text-ink-2">{t.common.photoCredits(credited.length)}</summary>
      <div className="mt-1 space-y-1">
        {credited.map((p) => (
          <PhotoCredit key={p.file} photo={p} />
        ))}
      </div>
    </details>
  );
}

/** Same credit for a photo that fills a panel: an (i) in the corner opens it. The nearest `relative` parent holds the panel. */
export function PhotoCreditCorner({ photo }: { photo?: PhotoInfo }) {
  if (!hasCredit(photo)) return null;
  return (
    <details>
      <summary aria-label={t.common.photoCredits(1)} className="absolute right-0 bottom-0 grid size-11 cursor-pointer list-none place-items-center [&::-webkit-details-marker]:hidden">
        <span className="grid size-6 place-items-center rounded-full bg-black/45 text-white">
          <Info size={14} aria-hidden />
        </span>
      </summary>
      <div className="absolute inset-x-2 bottom-12 rounded-lg bg-card p-2.5 text-ink shadow-float">
        <PhotoCredit photo={photo} />
      </div>
    </details>
  );
}
