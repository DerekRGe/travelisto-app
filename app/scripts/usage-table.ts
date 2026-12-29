/** The `usage` command's printout: totals by action and person, then page views by screen. */
export interface UsageSummary {
  from: string;
  to: string;
  by_name: { day: string; name: string; user: string; role: string; n: number }[];
  by_path: { day: string; path: string; n: number; users: number }[];
}

const pad = (s: string | number, w: number) => String(s).padEnd(w);

function table(head: string[], rows: (string | number)[][]): string[] {
  const w = head.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i]).length)));
  return [head.map((h, i) => pad(h, w[i])).join("  "), ...rows.map((r) => r.map((c, i) => pad(c, w[i])).join("  ").trimEnd())];
}

export function usageTable(u: UsageSummary): string {
  const sum = <T,>(rows: T[], key: (r: T) => string, n: (r: T) => number) => {
    const m = new Map<string, number>();
    for (const r of rows) m.set(key(r), (m.get(key(r)) ?? 0) + n(r));
    return [...m].sort((a, b) => b[1] - a[1]);
  };
  const people = [...new Set(u.by_name.map((r) => r.user))].sort();
  const names = sum(u.by_name, (r) => r.name, (r) => r.n);
  const perName = names.map(([name, total]) => [name, total, ...people.map((p) => u.by_name.filter((r) => r.name === name && r.user === p).reduce((a, r) => a + r.n, 0))]);
  const paths = sum(u.by_path, (r) => r.path, (r) => r.n);
  const days = new Set(u.by_path.map((r) => r.day)).size;
  return [
    `Usage ${u.from} to ${u.to}`,
    "",
    "Events by name (views are 'view')",
    ...(names.length ? table(["name", "total", ...people], perName) : ["  none recorded"]),
    "",
    `Page views by screen (${days} day${days === 1 ? "" : "s"} with views)`,
    ...(paths.length ? table(["path", "views", "days"], paths.map(([p, n]) => [p, n, new Set(u.by_path.filter((r) => r.path === p).map((r) => r.day)).size])) : ["  none recorded"]),
  ].join("\n");
}
