import clsx from "clsx";
import { useEffect, useState } from "react";
import type { Photo as PhotoInfo } from "@/lib/images";
import { onWake } from "@/lib/clock";
import { Photo, photoMissing, probePhoto } from "./Photo";

/**
 * Photos that are a bonus, not the content: when none can load, the space folds away smoothly instead of
 * leaving an empty block. One that fails among others keeps its fallback tile, so the row doesn't reflow.
 *
 *   <OptionalPhotos photos={list} className="mt-3 grid grid-cols-3 gap-2" photoClassName="aspect-square rounded-lg" />
 */
type Size = "thumb" | "full";

/** Which of these photos can't be shown right now, for a credit line that has to agree with the photos. */
export function usePhotoAvailability(photos: PhotoInfo[], size: Size = "full") {
  const missing = () => new Set(photos.flatMap((p) => (photoMissing(p, size) ? [p.file] : [])));
  const [gone, setGone] = useState(missing);
  const key = photos.map((p) => p.file).join();
  // On opening, on wake and back online: a space opens again only once its photo really loads.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for `photos`, a new array every render
  useEffect(() => {
    let live = true;
    const show = (file: string) => setGone((g) => (g.has(file) ? new Set([...g].filter((f) => f !== file)) : g));
    const check = () => {
      for (const p of photos) {
        if (!photoMissing(p, size)) show(p.file);
        else void probePhoto(p, size).then((ok) => live && ok && show(p.file));
      }
    };
    check();
    const stopWake = onWake(check);
    window.addEventListener("online", check);
    return () => {
      live = false;
      stopWake();
      window.removeEventListener("online", check);
    };
  }, [key, size]);
  return { gone, markGone: (file: string) => setGone((g) => new Set(g).add(file)) };
}

export type PhotoAvailability = ReturnType<typeof usePhotoAvailability>;

/** `availability` from usePhotoAvailability, when something beside the photos has to follow it. */
export function OptionalPhotos({ photos, availability, ...rest }: { photos: PhotoInfo[]; availability?: PhotoAvailability; className?: string; photoClassName?: string; size?: Size }) {
  return availability ? <PhotoGroup photos={photos} availability={availability} {...rest} /> : <OwnPhotoGroup photos={photos} {...rest} />;
}

function OwnPhotoGroup({ photos, ...rest }: { photos: PhotoInfo[]; className?: string; photoClassName?: string; size?: Size }) {
  return <PhotoGroup photos={photos} availability={usePhotoAvailability(photos, rest.size)} {...rest} />;
}

function PhotoGroup({ photos, availability, className, photoClassName, size = "full" }: { photos: PhotoInfo[]; availability: PhotoAvailability; className?: string; photoClassName?: string; size?: Size }) {
  const { gone, markGone } = availability;
  const none = photos.every((p) => gone.has(p.file));
  return (
    <span className={clsx("photo-collapse", none && "is-gone")} aria-hidden={none || undefined}>
      <span className={clsx("photo-collapse-inner block", className)}>
        {photos.map((p) => (
          <Photo key={p.file} photo={p} size={size} className={photoClassName} onUnavailable={() => markGone(p.file)} />
        ))}
      </span>
    </span>
  );
}
