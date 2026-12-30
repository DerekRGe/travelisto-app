/** What `triage-client.ts ack` prints: what the ack changed, and a clear warning for acks that matched nothing. */
export type AckResult = {
  ok?: boolean;
  counts?: { backlog: number; bookings: number; emails: number; stop_orders?: number };
  bookings_unmatched?: { id: string; version: number }[];
  backlog_unmatched?: string[];
  /** Emails a trip owner finished by hand after triage read them (roadmap G.11), or a wrong id: nothing of them was recorded. */
  emails_unmatched?: string[];
  /** Reordered days whose order changed again after triage read it: the next run writes the newer order. */
  stop_orders_unmatched?: string[];
};

export type BookableRow = { id: string; name_en: string; date?: string; status: string; needs_booking?: string };

/** Reminder after logging bookings: other chosen rows on the same day that still show as "to book", which a package or tour may include. */
export function sameDayToBook(targets: string[], booked: ReadonlySet<string>, rows: BookableRow[]): string {
  const dates = new Set(rows.filter((r) => targets.includes(r.id) && r.date).map((r) => r.date));
  const open = rows.filter((r) => r.date && dates.has(r.date) && r.status === "chosen" && r.needs_booking === "yes" && !booked.has(r.id));
  if (!open.length) return "";
  return [
    `Still "to book" on the same day as this booking: ${open.length}`,
    ...open.map((r) => `  ${r.id} (${r.date}): ${r.name_en}`),
    "If the booking includes any of these (a tour with entry tickets), log it on that row too, with no cost (triage-backlog step 3a).",
  ].join("\n");
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

export function ackReport(r: AckResult): { text: string; unmatched: number } {
  const missed = r.bookings_unmatched ?? [];
  const missedItems = r.backlog_unmatched ?? [];
  const c = r.counts;
  // The run checks these counts: closing an item but reading "0 backlog items" means the ack missed it.
  const days = c?.stop_orders ? `, ${plural(c.stop_orders, "reordered day")}` : "";
  const saved = c ? `Ack saved: ${plural(c.backlog, "backlog item")}, ${plural(c.bookings, "booking")}, ${plural(c.emails, "email")}${days}.` : "Ack saved.";
  // Not an error: the newer order is still waiting, and it marked triage dirty, so the next run picks it up.
  const moved = r.stop_orders_unmatched?.length
    ? `\nReordered again since this run read them (the next run writes the newer order): ${r.stop_orders_unmatched.join(", ")}`
    : "";
  const missedEmails = r.emails_unmatched ?? [];
  if (!missed.length && !missedItems.length && !missedEmails.length) return { text: saved + moved, unmatched: 0 };
  const lines = [saved + moved];
  if (missedEmails.length)
    lines.push(
      `NOT acknowledged: ${missedEmails.length} email(s), and no booking was made from them`,
      ...missedEmails.map((id) => `  ${id}`),
      "A trip owner finished each by hand since you read it (leave it as it is), or the id is wrong: check it against `triage-client.ts pending`.",
    );
  if (missedItems.length)
    lines.push(
      `NOT acknowledged: ${missedItems.length} backlog item(s) matched no item`,
      ...missedItems.map((id) => `  ${id}`),
      "Check each id against `triage-client.ts pending`, then ack it again.",
    );
  if (missed.length)
    lines.push(
      `NOT acknowledged: ${missed.length} booking ack(s) matched no booking at that version`,
      ...missed.map((m) => `  ${m.id} (version ${m.version})`),
      "Each was edited, cancelled or replaced since you read it (or the id is wrong). Re-read it",
      "(triage-client.ts pending / bookings --all), line the plan up with its current version, then ack that version.",
    );
  return { unmatched: missed.length + missedItems.length + missedEmails.length, text: lines.join("\n") };
}
