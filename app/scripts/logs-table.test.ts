import { describe, expect, it } from "vitest";
import { logLinesTable, logRollupTable } from "./logs-table";

describe("logs printouts", () => {
  it("prints warn/error lines with the short ref and the error class", () => {
    const out = logLinesTable({
      from: "2026-11-08",
      to: "2026-11-21",
      lines: [{ ts: "2026-11-13T03:14:15.926Z", level: "error", service: "api", event: "api.error", outcome: "failed", request_id: "8f1a2b3c4d5e6f70-SYD", route: "/api/state", status: 500, role: "traveler", actor: "9c1e04ab", error: { class: "Error", msg: "db" } }],
    });
    expect(out).toContain("8f1a2b3c");
    expect(out).toContain("Error/db");
    expect(out).not.toContain("4d5e6f70");
  });

  it("prints the roll-up summed or by day", () => {
    const row = { service: "api", event: "api.request", outcome: "ok", route: "/api/me", step: "", role: "traveler", status_class: "2xx", n: 12, avg_ms: 30, p50_ms: 50, p95_ms: 200, max_ms: 180 };
    expect(logRollupTable({ from: "a", to: "b", rows: [row] })).toContain("(summed)");
    expect(logRollupTable({ from: "a", to: "b", rows: [{ ...row, day: "2026-11-13" }] })).toContain("2026-11-13");
  });
});
