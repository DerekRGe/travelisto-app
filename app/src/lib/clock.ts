/** One clock for anything that shows "now": it ticks, and catches up the moment the page is back in view. */
import { useEffect, useState } from "react";
import { shiftNow } from "@/shared/deadline";
import { onDevTodayChange } from "@/shared/dev-clock";
import { tripToday } from "./dates";

/** Runs `fn` when the page comes back into view. Returns the cleanup. */
export function onWake(fn: () => void): () => void {
  const wake = () => {
    if (document.visibilityState === "visible") fn();
  };
  document.addEventListener("visibilitychange", wake);
  window.addEventListener("focus", wake);
  window.addEventListener("pageshow", wake);
  return () => {
    document.removeEventListener("visibilitychange", wake);
    window.removeEventListener("focus", wake);
    window.removeEventListener("pageshow", wake);
  };
}

/** Runs `tick` every `ms`, and on wake (timers stall in a background tab or a locked phone). Returns the cleanup. */
export function onClock(ms: number, tick: () => void): () => void {
  const interval = setInterval(tick, ms);
  const stopWake = onWake(tick);
  return () => {
    clearInterval(interval);
    stopWake();
  };
}

/** The current instant (ms), updated every 30 seconds and on wake. On the local preview, moved to the day its panel chose (shared/dev-clock.ts). */
export function useNow(ms = 30_000): number {
  const [now, setNow] = useState(() => shiftNow());
  useEffect(() => {
    const tick = () => setNow(shiftNow());
    const stopClock = onClock(ms, tick);
    const stopDev = onDevTodayChange(tick);
    return () => {
      stopClock();
      stopDev();
    };
  }, [ms]);
  return now;
}

/**
 * Today's calendar date in the trip's time zone, re-evaluated every minute and on wake. Reads Date.now, so a test
 * sets the day with vi.setSystemTime and Playwright with page.clock.
 */
export function useToday(): string {
  const [today, setToday] = useState(tripToday);
  useEffect(() => {
    const tick = () => setToday(tripToday());
    const stopClock = onClock(60_000, tick);
    const stopDev = onDevTodayChange(tick);
    return () => {
      stopClock();
      stopDev();
    };
  }, []);
  return today;
}
