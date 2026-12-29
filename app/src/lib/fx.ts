/**
 * The exchange rates for one day, for previews in forms ("≈ A$108 at 7 Nov's rate").
 *
 *   const rates = useFxFor("2027-02-11")   // FxRates, or undefined while loading
 *
 * Online it asks the worker (which fetches and stores the ECB rate for that day); offline, or on
 * failure, it uses the newest rates the app has, else none (a preview then shows no conversion). The server locks the real rate when the record saves.
 */
import { useEffect, useState } from "react";
import type { FxRates } from "@/shared/api";
import { usePeople } from "./people";

const cache = new Map<string, FxRates>();

export function useFxFor(date: string): FxRates {
  const people = usePeople();
  const latest = people.state?.fx_latest;
  const online = people.connection === "online";
  const [rates, setRates] = useState<FxRates | undefined>(() => cache.get(date));
  useEffect(() => {
    const hit = cache.get(date);
    setRates(hit);
    if (hit || !online || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    let live = true;
    fetch(`/api/fx?date=${date}`, { headers: { accept: "application/json" } })
      .then((r) => (r.ok ? (r.json() as Promise<FxRates>) : undefined))
      .then((r) => {
        if (!r) return;
        if (r.source === "ecb") cache.set(date, r);
        if (live) setRates(r);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [date, online]);
  return rates ?? (latest ? { ...latest, date } : { date, rate_date: date, rates: {}, source: "fallback" });
}
