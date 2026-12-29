/** A photo with the place's local-script name in tall characters down its edge (when a trip has one). */
import { tripSettings } from "@/shared/trip-settings";
import clsx from "clsx";
import type { ReactNode } from "react";
import { HeroArt } from "@/components/Motif";
import { Photo, PhotoCreditCorner } from "@/components/Photo";
import type { Photo as PhotoInfo } from "@/lib/images";

/** `credit={false}` only where the plate sits inside a link and the same photo is credited one tap further on. */
export function Plate({ photo, zh, seal, title, sub, priority, credit = true, className }: { photo?: PhotoInfo; zh?: string; seal?: string; title?: ReactNode; sub?: ReactNode; priority?: boolean; credit?: boolean; className?: string }) {
  return (
    <div className={clsx("plate relative isolate", className)}>
      {/* Only the picture is clipped: the credit's panel may be taller than a short plate. */}
      <div className="absolute inset-0 overflow-hidden [border-radius:inherit]">
        <HeroArt className="plate-art absolute -right-[12%] -bottom-[8%] -z-30 w-[85%]" />
        {photo && <Photo photo={photo} size="full" priority={priority} fallback={null} className="plate-photo absolute inset-0 -z-20 size-full" />}
        <span className="plate-scrim absolute inset-0 -z-10" aria-hidden />
      </div>
      {seal && (
        <span lang={tripSettings().localScript?.lang} className="plate-seal absolute top-3 left-3 font-zh sm:top-4 sm:left-4" aria-hidden>
          {seal}
        </span>
      )}
      {zh && (
        <span lang={tripSettings().localScript?.lang} className="plate-zh absolute top-3 right-3 font-zh sm:top-4 sm:right-4" aria-hidden>
          {zh}
        </span>
      )}
      {(title || sub) && (
        <div className="absolute inset-x-0 bottom-0 p-3 min-[22.5rem]:p-4 sm:p-5">
          {title && <h2 className="font-display text-base leading-tight font-medium text-balance [overflow-wrap:anywhere] min-[21.25rem]:text-lg min-[22.5rem]:text-xl min-[30rem]:text-2xl sm:text-3xl sm:leading-none lg:text-xl xl:text-2xl">{title}</h2>}
          {sub && <p className="mt-1.5 text-sm font-medium">{sub}</p>}
        </div>
      )}
      {credit && <PhotoCreditCorner photo={photo} />}
    </div>
  );
}
