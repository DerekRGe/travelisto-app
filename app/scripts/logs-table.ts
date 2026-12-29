/** The `logs` and `logs-rollup` commands' printouts (scripts/triage-client.ts, GET /api/triage/logs[/rollup]). */
export interface LogLinesResult {
  from: string;
  to: string;
  lines: { trip_id?: string | null; ts: string; level: string; service: string; event: string; outcome?: string | null; request_id?: string | null; route?: string | null; method?: string | null; status?: number | null; duration_ms?: number | null; role?: string | null; actor?: string | null; fields?: Record<string, unknown> | null; error?: { class?: string; code?: string; msg?: string } | null }[];
}
export interface LogRollupResult {
  from: string;
  to: string;
  rows: { trip_id?: string | null; day?: string; service: string; event: string; outcome: string; route: string; step: string; role: string; status_class: string; n: number; avg_ms: number | null; p50_ms: number | null; p95_ms: number | null; max_ms: number | null }[];
}

const cell = (v: unknown) => (v === null || v === undefined || v === "" ? "-" : String(v));

function table(head: string[], rows: unknown[][]): string[] {
  const text = rows.map((r) => r.map(cell));
  const w = head.map((h, i) => Math.max(h.length, ...text.map((r) => r[i].length)));
  return [head.map((h, i) => h.padEnd(w[i])).join("  "), ...text.map((r) => r.map((c, i) => c.padEnd(w[i])).join("  ").trimEnd())];
}

export function logLinesTable(r: LogLinesResult): string {
  const rows = r.lines.map((l) => [
    l.trip_id ?? "platform",
    l.ts.slice(0, 19).replace("T", " "),
    l.level,
    l.service,
    l.event,
    l.outcome,
    l.request_id?.slice(0, 8),
    l.route,
    l.status,
    l.duration_ms,
    l.role,
    l.actor,
    [l.error ? `${l.error.class}/${l.error.msg}${l.error.code ? `/${l.error.code}` : ""}` : "", l.fields ? Object.entries(l.fields).map(([k, v]) => `${k}=${v}`).join(" ") : ""].filter(Boolean).join(" "),
  ]);
  return [`Log lines ${r.from} to ${r.to} (warn and error, newest first)`, "", ...(rows.length ? table(["trip", "time (UTC)", "level", "service", "event", "outcome", "ref", "route", "status", "ms", "role", "actor", "detail"], rows) : ["  none recorded"])].join("\n");
}

export function logRollupTable(r: LogRollupResult): string {
  const byDay = r.rows.some((x) => x.day);
  const rows = r.rows.map((x) => [...(byDay ? [x.day] : []), x.trip_id ?? "platform", x.service, x.event, x.outcome, x.route || x.step, x.role, x.status_class, x.n, x.p50_ms, x.p95_ms, x.max_ms]);
  const head = [...(byDay ? ["day"] : []), "trip", "service", "event", "outcome", "route/step", "role", "status", "n", "p50", "p95", "max"];
  return [`Log roll-up ${r.from} to ${r.to}${byDay ? "" : " (summed)"}`, "", ...(rows.length ? table(head, rows) : ["  none recorded"])].join("\n");
}
