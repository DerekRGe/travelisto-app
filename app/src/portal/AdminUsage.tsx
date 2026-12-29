import { useEffect, useId, useState, type PointerEvent } from "react";
import { ASSISTANT_DISPLAY_NAME } from "@/lib/assistant";
import type { AdminUsage as Usage } from "@/shared/portal";
import { ADMIN_CARD_TITLE, AdminSectionTitle } from "./AdminTitles";
import { portalApi } from "./api";
import { adminText, portalLocale } from "./text";

/** Bytes as a person reads them: "1.2 MB". */
function formatBytes(n: number, locale = portalLocale()): string {
  const units = ["B", "kB", "MB", "GB"];
  let v = n;
  let i = 0;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: v < 10 && i > 0 ? 1 : 0 }).format(v)} ${units[i]}`;
}

/** "30 Jan" for an ISO day. */
const shortDay = (iso: string, locale = portalLocale()) => new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`));

/**
 * One measure a day as columns, oldest first: the trend over the last 30 days. One series, drawn in ink (the portal has no accent).
 * Pointing at or touching a day names it and its figure in the line above the columns; the same figures are a table for a screen
 * reader. `max` sets the scale (shared between trips so their charts compare); `axis` adds the peak line and the first and last day.
 */
function DayBars({ days, values, max, tip, summary, caption, axis = false, height }: { days: string[]; values: number[]; max?: number; tip: (day: string, value: number) => string; summary: string; caption: string; axis?: boolean; height: string }) {
  const a = adminText().usage;
  const [at, setAt] = useState<number | null>(null);
  const top = Math.max(1, max ?? 0, ...values);
  const n = (x: number) => new Intl.NumberFormat(portalLocale()).format(x);
  const point = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const i = Math.floor(((e.clientX - box.left) / box.width) * days.length);
    setAt(Math.min(days.length - 1, Math.max(0, i)));
  };
  return (
    <div>
      <p className="min-h-5 text-meta tabular-nums text-ink-2" aria-hidden>
        {at === null ? summary : tip(shortDay(days[at]), values[at])}
      </p>
      <div className={`relative mt-2 ${height}`} aria-hidden>
        {axis && (
          <span className="absolute inset-x-0 top-0 border-t border-dashed border-line-strong">
            <span className="absolute -top-2 right-0 bg-card pl-1 text-xs tabular-nums text-ink-3">{n(top)}</span>
          </span>
        )}
        <div className="absolute inset-0 flex touch-pan-y items-end gap-0.5 border-b border-line-strong" onPointerMove={point} onPointerDown={point} onPointerLeave={() => setAt(null)}>
          {values.map((v, i) => (
            <span key={days[i]} className={`flex h-full min-w-0 flex-1 items-end ${at === i ? "bg-sunken" : ""}`}>
              <span className={`block w-full rounded-t-sm ${v > 0 ? "bg-ink" : "bg-line-strong"} ${at !== null && at !== i ? "opacity-40" : ""}`} style={{ height: v > 0 ? `max(2px, ${(v / top) * 100}%)` : "1px" }} />
            </span>
          ))}
        </div>
      </div>
      {axis && (
        <p className="mt-1 flex justify-between text-xs tabular-nums text-ink-3" aria-hidden>
          <span>{shortDay(days[0])}</span>
          <span>{shortDay(days[days.length - 1])}</span>
        </p>
      )}
      <div className="sr-only">
        <table>
        <caption>{caption}</caption>
        <thead>
          <tr>
            <th scope="col">{a.tableDay}</th>
            <th scope="col">{caption}</th>
          </tr>
        </thead>
        <tbody>
          {days.map((d, i) => (
            <tr key={d}>
              <th scope="row">{shortDay(d)}</th>
              <td>{n(values[i])}</td>
            </tr>
          ))}
        </tbody>
        </table>
      </div>
    </div>
  );
}

/** How full one store is: the figure of its limit, and a bar of the share. */
function Meter({ label, used, limit }: { label: string; used: number; limit: number }) {
  const a = adminText().usage;
  const share = Math.min(1, used / limit);
  return (
    <div>
      <p className="flex flex-wrap items-baseline justify-between gap-x-3 text-meta">
        <span className="text-ink-3">{label}</span>
        <span className="tabular-nums text-ink-2">{a.ofLimit(formatBytes(used), formatBytes(limit))}</span>
      </p>
      <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-sunken" aria-hidden>
        <span className="block h-full rounded-full bg-ink" style={{ width: used > 0 ? `max(2px, ${share * 100}%)` : 0 }} />
      </div>
    </div>
  );
}

/**
 * The Overview's usage (roadmap U.5d): requests a day and the assistant's time as charts over the last 30 days, storage beside the
 * free plan's limits, in total and for each trip (owner review, 2026-12-06: charts, so a trend shows). The operator's capacity view, per
 * trip only: nothing here is about a person. The trips are rows of one panel, each with its own small chart on one shared scale.
 */
export function AdminUsage() {
  const a = adminText().usage;
  const uid = useId();
  const [usage, setUsage] = useState<Usage | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    portalApi.usage().then(setUsage, () => setFailed(true));
  }, []);
  const n = (x: number) => new Intl.NumberFormat(portalLocale()).format(x);
  const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);
  const runsName = a.minutesADay(ASSISTANT_DISPLAY_NAME);
  const tripMax = usage ? Math.max(1, ...usage.trips.flatMap((t) => t.requests)) : 1;
  return (
    <section aria-labelledby={`${uid}-h`} className="space-y-3">
      <div>
        <AdminSectionTitle id={`${uid}-h`} className="">
          {a.heading}
        </AdminSectionTitle>
        <p className="mt-1 max-w-2xl text-meta text-ink-3">{a.lede}</p>
      </div>
      {failed && (
        <p role="alert" className="text-sm problem">
          {a.failed}
        </p>
      )}
      {usage && (
        <>
          <div className="card p-4" data-usage="total">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
              <h3 className={ADMIN_CARD_TITLE}>{a.total}</h3>
              <span className="text-meta text-ink-3">{a.last30}</span>
            </div>
            <div className="mt-3 grid gap-x-8 gap-y-6 lg:grid-cols-[3fr_2fr]">
              <div>
                <h4 className="text-sm font-semibold text-ink">{a.requestsADay}</h4>
                <dl className="mt-1 flex flex-wrap gap-x-6 gap-y-1 text-meta">
                  <div>
                    <dt className="text-ink-3">{a.today}</dt>
                    <dd className="font-display text-xl tabular-nums text-ink">{n(usage.total.requests.at(-1) ?? 0)}</dd>
                    <dd className="sr-only">{a.perDay(n(usage.total.requests.at(-1) ?? 0), n(usage.limits.requests_per_day))}</dd>
                  </div>
                  <div>
                    <dt className="text-ink-3">{a.busiest}</dt>
                    <dd className="font-display text-xl tabular-nums text-ink">{n(Math.max(0, ...usage.total.requests))}</dd>
                  </div>
                  <div>
                    <dt className="text-ink-3">{a.month}</dt>
                    <dd className="font-display text-xl tabular-nums text-ink">{n(sum(usage.total.requests))}</dd>
                  </div>
                </dl>
                <div className="mt-2">
                  <DayBars axis height="h-32" days={usage.days} values={usage.total.requests} caption={a.requestsADay} summary={a.perDay(n(usage.total.requests.at(-1) ?? 0), n(usage.limits.requests_per_day))} tip={(d, v) => a.dayRequests(d, n(v))} />
                </div>
              </div>
              <div className="space-y-6">
                <div>
                  <h4 className="text-sm font-semibold text-ink">{runsName}</h4>
                  <div className="mt-1">
                    <DayBars axis height="h-16" days={usage.days} values={usage.total.runs.by_day} caption={runsName} summary={a.runsValue(usage.total.runs.count, usage.total.runs.minutes)} tip={(d, v) => a.dayMinutes(d, n(v))} />
                  </div>
                </div>
                <div>
                  <h4 className="text-sm font-semibold text-ink">{a.storage}</h4>
                  <div className="mt-2 space-y-3">
                    <Meter label={a.database} used={usage.total.db_bytes} limit={usage.limits.database_bytes_total} />
                    <Meter label={a.files} used={usage.total.file_bytes} limit={usage.limits.file_bytes} />
                  </div>
                </div>
              </div>
            </div>
            <p className="mt-4 text-meta text-ink-3">
              {a.limitsNote} {a.storageNote}
            </p>
          </div>
          <div className="card">
            <h3 className={`${ADMIN_CARD_TITLE} px-4 pt-4`}>{a.byTrip}</h3>
            <ul className="mt-1 divide-y divide-line">
              {usage.trips.map((t) => (
                <li key={t.id} className="grid gap-x-8 gap-y-3 p-4 sm:grid-cols-2" data-usage={t.id}>
                  <div className="min-w-0">
                    <h4 className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">
                      {t.name}
                      {t.life === "archived" && <span className="ml-2 font-normal text-ink-3">({a.archived})</span>}
                    </h4>
                    <dl className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-meta text-ink-2">
                      <dt className="text-ink-3">{a.database}</dt>
                      <dd>{t.storage ? formatBytes(t.storage.db_bytes) : a.notCounted}</dd>
                      <dt className="text-ink-3">{a.files}</dt>
                      <dd>{t.storage ? a.filesValue(formatBytes(t.storage.file_bytes), n(t.storage.file_count), t.storage.partial) : a.notCounted}</dd>
                      <dt className="text-ink-3">{a.runs(ASSISTANT_DISPLAY_NAME)}</dt>
                      <dd>{a.runsValue(t.runs.count, t.runs.minutes)}</dd>
                    </dl>
                    {t.storage && <p className="mt-1.5 text-meta text-ink-3">{a.countedOn(t.storage.counted_on)}</p>}
                  </div>
                  <div className="min-w-0">
                    <p className="text-meta text-ink-3">{a.month}</p>
                    <p className="font-display text-xl tabular-nums text-ink">{n(sum(t.requests))}</p>
                    <DayBars height="h-12" max={tripMax} days={usage.days} values={t.requests} caption={`${t.name}: ${a.requestsADay}`} summary={a.todayValue(n(t.requests.at(-1) ?? 0))} tip={(d, v) => a.dayRequests(d, n(v))} />
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </>
      )}
    </section>
  );
}
