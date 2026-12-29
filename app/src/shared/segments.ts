/**
 * A leg's flights (or trains) one by one, from transport.csv's `segments` column:
 *
 *   CX134 MEL T2 08:40 → HKG T1 14:50; CX312 HKG T1 17:05 → PEK T3 20:30
 *   AC29 YVR M 14:20 → PEK T3 18:20+1
 *
 * Each segment is `<number> <from> [<terminal>] <HH:MM>[+days] → <to> [<terminal>] <HH:MM>[+days|-days]`,
 * separated by `;`. A day offset is counted from the leg's date and is what the booking says: `+1` an arrival the day
 * after, `+0` the same day (a landing "before" the take-off, east over the date line), `-1` the day before (west to east
 * over the date line just after midnight). On a take-off it says the day a connection leaves.
 *
 * With no offset written the day is a guess from the order of the clocks (a landing earlier than its take-off is the next
 * day), which is wrong across some time zones: `departExplicit` and `arriveExplicit` say which days were written, and
 * shared/journey-times.ts works the others out from the airports' zones. Shared by the schema (validation) and the app.
 */
export interface Segment {
  number: string;
  from: string;
  fromTerminal?: string;
  depart: string;
  to: string;
  toTerminal?: string;
  arrive: string;
  /** days after the leg's date the segment lands (0 = same day, -1 = the day before) */
  arriveDays: number;
  /** days after the leg's date it takes off */
  departDays: number;
  /** The segment wrote its landing day (`+1`, `+0`, `-1`): not a guess from the clocks. */
  arriveExplicit: boolean;
  /** The segment wrote its take-off day. */
  departExplicit: boolean;
}

const END = String.raw`([A-Z]{3})(?:\s+([A-Z0-9]{1,3}))?\s+(\d{2}:\d{2})`;
const SEG = new RegExp(String.raw`^([A-Z0-9]{2,8})\s+${END}(?:\s*\+(\d))?\s*(?:→|->)\s*${END}(?:\s*([+-]\d))?$`);

const mins = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));

/** Parse a `segments` value; `null` when any part doesn't match the format. */
export function parseSegments(s: string | undefined): Segment[] | null {
  if (!s?.trim()) return null;
  const out: Segment[] = [];
  let day = 0;
  let last = -1;
  for (const part of s.split(";").map((p) => p.trim()).filter(Boolean)) {
    const m = SEG.exec(part);
    if (!m) return null;
    const [, number, from, fromTerminal, depart, leaves, to, toTerminal, arrive, lands] = m;
    if ([depart, arrive].some((x) => Number(x.slice(0, 2)) > 23 || Number(x.slice(3)) > 59)) return null;
    // A connection that departs "earlier" than the last arrival is the next day.
    if (leaves) day = Number(leaves);
    else if (last >= 0 && mins(depart) < last) day += 1;
    const arriveDays = lands ? Number(lands) : day + (mins(arrive) < mins(depart) ? 1 : 0);
    out.push({ number, from, fromTerminal, depart, to, toTerminal, arrive, arriveDays, departDays: day, arriveExplicit: !!lands, departExplicit: !!leaves });
    day = arriveDays;
    last = mins(arrive);
  }
  return out.length ? out : null;
}

/** "2h15" between landing and the next take-off (same-day or overnight). */
export function layover(a: Segment, b: Segment): string {
  const gap = (b.departDays - a.arriveDays) * 1440 + mins(b.depart) - mins(a.arrive);
  const h = Math.floor(gap / 60);
  const m = gap % 60;
  return h ? `${h}h${m ? String(m).padStart(2, "0") : ""}` : `${m}m`;
}
