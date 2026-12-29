/**
 * Operational log lines for scripts that call the app's API (service `script`, docs/logging.md). Same envelope,
 * registry and redactor as the worker; written as one JSON object per line to stderr, so a script's human output
 * on stdout (tables, messages for a person) stays clean. Those printouts are EXEMPT from the contract: a CLI
 * talking to a person may print what it likes. What a script did to the live app is logged here.
 *
 *   scriptLog.warn("script.api_failed", { command: "pending" }, { status: 503, err: e });
 */
import { cleanFields, cleanRoute, errorInfo, type LogLine } from "../src/shared/log-core";
import { LOG_EVENTS, type LogEventName, type LogFields, type LogLevel, type LogOutcome } from "../src/shared/log-events";

type ScriptEvent = { [K in LogEventName]: (typeof LOG_EVENTS)[K]["service"] extends "script" ? K : never }[LogEventName];

interface Opts {
  outcome?: LogOutcome;
  status?: number;
  duration_ms?: number;
  /** An API route PATTERN (`/api/triage/pending`), never a URL with ids or a query string. */
  route?: string;
  method?: string;
  err?: unknown;
}

function write<E extends ScriptEvent>(level: LogLevel, event: E, fields: LogFields<E> | undefined, opts: Opts = {}): LogLine {
  const clean = cleanFields(event, fields as Record<string, unknown> | undefined);
  const line = Object.fromEntries(
    Object.entries({
      ts: new Date().toISOString(),
      level,
      service: LOG_EVENTS[event].service,
      event,
      outcome: opts.outcome ?? (level === "error" || level === "warn" ? "failed" : "ok"),
      route: cleanRoute(opts.route),
      method: opts.method,
      status: opts.status,
      duration_ms: opts.duration_ms,
      role: "triage",
      fields: clean.fields,
      error: opts.err === undefined ? undefined : errorInfo(opts.err, level === "error"),
      redacted: clean.redacted || undefined,
    }).filter(([, v]) => v !== undefined),
  ) as unknown as LogLine;
  process.stderr.write(`${JSON.stringify(line)}\n`);
  return line;
}

export const scriptLog = {
  info: <E extends ScriptEvent>(event: E, fields?: LogFields<E>, opts?: Opts) => write("info", event, fields, opts),
  warn: <E extends ScriptEvent>(event: E, fields?: LogFields<E>, opts?: Opts) => write("warn", event, fields, opts),
  error: <E extends ScriptEvent>(event: E, err: unknown, fields?: LogFields<E>, opts?: Opts) => write("error", event, fields, { ...opts, err }),
};
