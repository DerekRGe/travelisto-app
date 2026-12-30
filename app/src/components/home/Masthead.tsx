import type { ReactNode } from "react";

/**
 * The trip's look on Home on a trip day (roadmap D.10, S-F8): the look's backdrop band behind a short heading, as
 * the planning and after Homes have it behind their map. Short on purpose, so what follows (the list, the Now card) stays on the first
 * screen. It draws only what the look brings: no colour or font of its own.
 *
 * `top`: cards above everything (a proposal that waits for me). They sit inside the band, so it starts at the top of the page, behind them.
 * `lead`: what comes above the heading (a trip day's whole-trip map): the band then stays full down to the heading and fades only
 * under it (src/index.css .home-masthead-tall).
 */
export function Masthead({ children, top, lead }: { children: ReactNode; top?: ReactNode; lead?: ReactNode }) {
  return (
    <div className={lead === undefined ? "relative isolate" : "home-masthead-tall relative isolate"}>
      <div className="home-backdrop" aria-hidden />
      {top}
      {lead}
      {children}
    </div>
  );
}
