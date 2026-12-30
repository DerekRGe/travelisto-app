/**
 * Home follows the trip: one Home per phase (lib/phase.ts), with the proposals waiting for my answer always first.
 *   planning    components/home/HomePlanning.tsx: what has to be done, under the route map
 *   final-week  components/home/HomeFinalWeek.tsx
 *   trip        components/home/HomeTrip.tsx: now and next, then the rest of today
 *   after       components/home/HomeAfter.tsx
 * Family get their own Home (FamilyNowPage).
 */
import type { ReactNode } from "react";
import { PendingApprovals } from "@/components/collab/PendingApprovals";
import { HomeAfter } from "@/components/home/HomeAfter";
import { HomeFinalWeek } from "@/components/home/HomeFinalWeek";
import { HomePlanning } from "@/components/home/HomePlanning";
import { HomeTrip } from "@/components/home/HomeTrip";
import { LoadError } from "@/components/LoadError";
import { NotifyPrompt } from "@/components/NotifyPrompt";
import { useContent } from "@/lib/content";
import { usePeople } from "@/lib/people";
import { usePhase, type PhaseMode } from "@/lib/phase";
import FamilyNowPage from "./FamilyNowPage";

export default function HomePage() {
  const { data, status, reload } = useContent();
  const { isFamily } = usePeople();
  const { mode } = usePhase();
  if (!data && status === "error") return <LoadError onRetry={reload} />;
  if (isFamily) return <FamilyNowPage />;
  return (
    <ModeHome
      mode={mode}
      top={
        <>
          <PendingApprovals className="mb-6" />
          <NotifyPrompt className="mb-6" />
        </>
      }
    />
  );
}

/** `top`: the cards above everything. Each Home puts them inside its backdrop band, so the band starts at the top of the page, behind them. */
function ModeHome({ mode, top }: { mode: PhaseMode; top: ReactNode }) {
  switch (mode) {
    case "trip":
      return <HomeTrip top={top} />;
    case "final-week":
      // Short on purpose: its own list, the first day and a row of links. The planning Home doesn't follow (U8).
      return <HomeFinalWeek top={top} />;
    case "after":
      return <HomeAfter top={top} />;
    default:
      return <HomePlanning top={top} />;
  }
}
