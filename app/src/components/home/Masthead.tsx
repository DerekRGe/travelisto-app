import clsx from "clsx";
import type { ReactNode } from "react";
import { HeroArt } from "@/components/Motif";

/**
 * The trip's look on Home in the final week and on a trip day (roadmap D.10, S-F8): the look's backdrop band and its drawing
 * behind a short heading, as the planning and after Homes have them behind their map. Short on purpose, so what follows (the
 * list, the Now card) stays on the first screen. It draws only what the look brings: no colour or font of its own.
 *
 * `lead`: what comes above the heading inside the band (a trip day's whole-trip map): the band then runs from the top of the
 * page down to the heading, and the drawing sits beside the heading, which must leave it room on its right (`pr-22`
 * below 1440 px) (src/index.css .home-masthead-tall).
 */
export function Masthead({ children, lead, className }: { children: ReactNode; lead?: ReactNode; className?: string }) {
  return (
    <div className={clsx("relative isolate", lead !== undefined && "home-masthead-tall", className)}>
      <div className="home-backdrop" aria-hidden />
      <div className="home-masthead-art" aria-hidden>
        <HeroArt className="w-full text-accent" />
      </div>
      {lead}
      {children}
    </div>
  );
}
