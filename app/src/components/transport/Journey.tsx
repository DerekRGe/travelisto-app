/**
 * A leg's journey as a vertical timeline, one stop per line, so times, airports and terminals
 * read at a glance (and at the check-in desk) instead of hiding in notes:
 *
 *   08:40 AEDT  MEL  Faraway · Terminal 2
 *     │    ✈ CX134 · 3h20
 *   14:50 HKT   HKG  Hong Kong · Terminal 1
 *     ┆    2h15 connection in Hong Kong
 *   17:05 HKT   HKG  …
 *
 * Each time is local to its airport and carries that airport's time zone when it is known; the day mark (+1, -1) and the
 * length of each flight come from the exact moments (shared/journey-times.ts), never from a guess.
 *
 *   <Journey leg={leg} />            // from the leg's `segments`; nothing when it has none
 *   <Journey leg={leg} fallback />   // else one line from the leg's own times and places
 */
import clsx from "clsx";
import { Clock } from "lucide-react";
import { Fragment } from "react";
import { t } from "@/i18n";
import { type EndZone, endZone } from "@/lib/journey-labels";
import { useJourneyTimes } from "@/lib/journey-zones";
import { durationText, type JourneyEnd, type JourneyTimes, layoverMinutes } from "@/shared/journey-times";
import type { TransportLeg } from "@/shared/schema";
import { layover, parseSegments, type Segment } from "@/shared/segments";
import { tripSettings } from "@/shared/trip-settings";
import { LEG_ICON, splitLocal } from "./legs";

/** An airport's name by IATA code, from the trip's settings (`airports`). Anything else shows its code alone. */
const airportName = (code: string): string | undefined => tripSettings().airports?.[code];

interface Stop {
  time?: string;
  days: number;
  zone?: EndZone;
  code?: string;
  name: string;
  zh?: string;
  terminal?: string;
}
type Step = { kind: "stop"; stop: Stop } | { kind: "ride"; number?: string; minutes?: number } | { kind: "change"; text: string };

const terminal = (s?: string) => (s ? t.transport.terminal(s.replace(/^T(?=\d)/, "")) : undefined);

function steps(leg: TransportLeg, times: JourneyTimes, segs: Segment[] | null): Step[] {
  const from = splitLocal(leg.from_place);
  const to = splitLocal(leg.to_place);
  const stop = (e: JourneyEnd, rest: Pick<Stop, "code" | "name" | "zh">, withTerminal: boolean): Step => ({
    kind: "stop",
    stop: { time: e.time, days: e.days, zone: endZone(e), ...rest, ...(withTerminal ? { terminal: terminal(e.terminal) } : {}) },
  });
  const out: Step[] = [];
  const last = times.flights.length - 1;
  times.flights.forEach((f, i) => {
    if (i > 0) {
      const wait = layoverMinutes(times.flights[i - 1], f);
      const gap = wait !== undefined ? durationText(wait) : segs ? layover(segs[i - 1], segs[i]) : undefined;
      if (gap) out.push({ kind: "change", text: t.transport.connection(gap, airportName(f.from.code ?? "") ?? f.from.code ?? "") });
    }
    if (segs) {
      out.push(
        stop(f.from, { code: f.from.code, name: airportName(f.from.code ?? "") ?? "", zh: i === 0 ? from.zh : undefined }, true),
        { kind: "ride", number: f.number, minutes: f.minutes },
        stop(f.to, { code: f.to.code, name: airportName(f.to.code ?? "") ?? "", zh: i === last ? to.zh : undefined }, true),
      );
    } else {
      out.push(stop(f.from, { name: from.en, zh: from.zh }, false), { kind: "ride", number: f.number, minutes: f.minutes }, stop(f.to, { name: to.en, zh: to.zh }, false));
    }
  });
  return out;
}

export function Journey({ leg, fallback, className }: { leg: TransportLeg; fallback?: boolean; className?: string }) {
  const times = useJourneyTimes()(leg);
  const segs = parseSegments(leg.segments);
  if (!times || !(segs || fallback)) return null;
  const list = steps(leg, times, segs);
  const Icon = LEG_ICON[leg.kind];
  return (
    <div className={className}>
      <ol aria-label={t.transport.journey} className="grid grid-cols-[minmax(3.25rem,auto)_0.75rem_minmax(0,1fr)] gap-x-3">
        {list.map((s, i) => (
          <Fragment key={i}>
            {s.kind === "stop" ? (
              <li className="contents">
                <span className="py-0.5 whitespace-nowrap">
                  <span className="text-lead leading-6 font-semibold tabular-nums text-ink">
                    {s.stop.time ?? "—"}
                    {s.stop.days !== 0 && (
                      <sup className="ml-0.5 text-xs font-medium text-accent" aria-label={s.stop.days > 0 ? t.transport.laterDay(s.stop.days) : t.transport.earlierDay(-s.stop.days)}>
                        {s.stop.days > 0 ? "+" : "−"}
                        {Math.abs(s.stop.days)}
                      </sup>
                    )}
                  </span>
                  {s.stop.time && s.stop.zone && (
                    <span className="ml-1.5 text-meta font-medium text-ink-3" title={s.stop.zone.title}>
                      {s.stop.zone.short}
                      <span className="sr-only"> ({s.stop.zone.title})</span>
                    </span>
                  )}
                </span>
                <span className="flex justify-center pt-2" aria-hidden>
                  <span className="size-2.5 rounded-full border-2 border-accent bg-card" />
                </span>
                <span className="min-w-0 py-0.5">
                  <span className="block leading-6 [overflow-wrap:anywhere]">
                    {s.stop.code && <span className="mr-1.5 font-semibold tracking-wide text-ink">{s.stop.code}</span>}
                    <span className={s.stop.code ? "text-ink-2" : "font-medium text-ink"}>{s.stop.name}</span>
                  </span>
                  {(s.stop.terminal || s.stop.zh) && (
                    <span className="block text-meta leading-snug text-ink-3">
                      {s.stop.terminal}
                      {s.stop.terminal && s.stop.zh && " · "}
                      {s.stop.zh && (
                        <span lang={tripSettings().localScript?.lang} className="zh">
                          {s.stop.zh}
                        </span>
                      )}
                    </span>
                  )}
                </span>
              </li>
            ) : (
              <li className="contents">
                <span aria-hidden />
                <span className="flex justify-center" aria-hidden>
                  <span className={clsx("w-0 border-l-2", s.kind === "ride" ? "border-accent/50" : "border-dashed border-line-strong")} />
                </span>
                <span className="py-1.5 text-meta text-ink-3">
                  {s.kind === "ride" ? (
                    (s.number || s.minutes !== undefined) && (
                      <span className="inline-flex items-center gap-1.5 font-medium text-ink-2">
                        <Icon size={14} aria-hidden /> {s.number}
                        {s.number && s.minutes !== undefined && <span aria-hidden>·</span>}
                        {s.minutes !== undefined && <span className="tabular-nums">{durationText(s.minutes)}</span>}
                      </span>
                    )
                  ) : (
                    <span className="inline-flex items-center gap-1.5 rounded-lg bg-sunken px-2.5 py-1">
                      <Clock size={14} aria-hidden /> {s.text}
                    </span>
                  )}
                </span>
              </li>
            )}
          </Fragment>
        ))}
      </ol>
      {!times.timed && !times.pending && <p className="mt-2 text-meta text-ink-3">{t.transport.durationUnknown}</p>}
    </div>
  );
}
