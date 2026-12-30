/**
 * Protected facts in a translation: times, dates, amounts, flight and train numbers, phone numbers,
 * URLs and booking-style identifiers. These are swapped for {{F0}} placeholders before text goes to
 * a model and restored from the source afterwards, so the model can't change one.
 *
 * Deliberately not protected: ordinary quantities ("3 nights", "45 min", "2 people"). Models keep
 * those fine, and a translation may spell them out ("dos personas"), so checking them would only
 * throw away good Spanish. Navigation identifiers (Line 10, Exit 2) are protected and compared
 * by their kind and value, allowing English and Spanish labels to differ.
 *
 * Month-name dates are the one fact not restored as written: they render in the reader's language
 * ("Nov 8–18" → "8–11 nov") and compare by value, so a correct "8 de noviembre" passes.
 */
import { isoCurrencies } from "./currencies";

const D ="[0-9０-９]";
const L = "(?<![\\p{L}\\p{N}])";
const R = "(?![\\p{L}\\p{N}])";
const DASH = "[-–—－~〜]";
/** Case-insensitive, for one part of a pattern. */
const ci = (s: string) => s.replace(/\[[^\]]*\]|[a-z]/g, (m) => (m.length > 1 ? `[${m.slice(1, -1)}${m.slice(1, -1).toUpperCase()}]` : `[${m}${m.toUpperCase()}]`));

// May is capitalized only: "you may 5" isn't a date, and the Spanish short form never comes up here.
const MONTH = `(?:${ci("jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|enero|ene|febrero|marzo|abril|abr|mayo|junio|julio|agosto|ago|septiembre|setiembre|octubre|noviembre|diciembre|dic")}|May)`;
/** A day of the month, never the hour of a time ("Nov 8, 18:30"). */
const DAY = `${D}{1,2}(?:st|nd|rd|th)?(?![:：.]${D})`;
const NOT_QUANTITY = "(?!\\s+(?:nights?|days?|weeks?|hours?|people|km|min|noches?|d[ií]as?|semanas?|horas?|personas?))";
/** A further day in a list or range is 1–31, so a count after a date ("May 1, 50 boats") stays out of it. */
const NEXT_DAY = `(?=(?:[0０]?[1-9１-９]|[1１2２]${D}|[3３][0０1１])(?!${D}))${DAY}`;
const DAY_TAIL = `(?:(?:\\s*${DASH}\\s*|\\s*,\\s*|\\s*&\\s*|\\s+(?:and|y|al|a|to|through)\\s+)${NEXT_DAY}${NOT_QUANTITY})*`;
/** What may follow a listed day; any other lower-case word makes the number a count ("March 1, 20 boats", "Mar 3 and 4 hotels"). */
const AFTER_DAY = ci("and|or|to|through|at|in|on|for|from|with|by|if|when|only|is|are|was|were|will|we|you|they|it|the|y|e|o|u|a|al|en|de|del|con|por|para|desde|hasta|si|es|son|el|la|los|las|se");
const NOT_COUNTED = `(?!\\s+(?!(?:${AFTER_DAY})${R})\\p{Ll})`;
/** A day with a month of its own is another date: the 14 of "Mar 9 – 14 April". */
const NO_OWN_MONTH = `(?!\\s+(?:(?:de|of)\\s+)?${MONTH}${R})`;
/** The days after "Nov 8": a range as it is, a list only while each number can be a day. */
const LIST_TAIL = `(?:(?:\\s*${DASH}\\s*|\\s+(?:al|a|to|through)\\s+)${NEXT_DAY}${NOT_QUANTITY}${NO_OWN_MONTH}|(?:\\s*[,&]\\s*|\\s+(?:and|y)\\s+)${NEXT_DAY}${NOT_QUANTITY}${NOT_COUNTED}${NO_OWN_MONTH})*`;
const WEEKDAY = `(?:${ci("mon|tue|wed|thu|fri|sat|sun|lun|mar|mi[eé]|jue|vie|s[aá]b|dom|lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo")})`;
const ES_DAYNAME = ci("lun(?:es)?|mar(?:tes)?|mi[eé](?:rcoles)?|jue(?:ves)?|vie(?:rnes)?|s[aá]b(?:ado)?|dom(?:ingo)?");
const DAYNAME = `(?:${ES_DAYNAME}|${ci("mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:rs|rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?")})`;
const UNTIL = `(?:\\s*${DASH}\\s*|\\s+${ci("(?:to|through|al|a)")}\\s+)`;
/** The end of a range whose month is said once, after its second weekday: " – Sun 14 February", " – Sun Apr 4", " al dom 14 de febrero". */
const untilDay = (dayname: string) => `${UNTIL}(?:${dayname})\\.?,?\\s+(?:${DAY}\\s+(?:(?:de|of)\\s+)?${MONTH}|${MONTH}\\.?\\s*${DAY})${R}`;
/** Its first day has no month beside it, so it is a fact of its own: the 9 of "Tue 9 – Sun 14 February", the 30 of "Tue 30 – Sun Apr 4". */
const RANGE_START = `(?<=${L}${DAYNAME}\\.?,?\\s+)${DAY}(?=${untilDay(DAYNAME)})`;
/** Month names that are only Spanish, and the short ones both languages share when they are lower-case ("feb"): English writes "Feb". */
const ES_MONTH = `(?:${ci("enero|ene|febrero|marzo|abril|abr|mayo|junio|julio|agosto|ago|septiembre|setiembre|octubre|noviembre|diciembre|dic")}|feb|mar|jun|jul|sept?|oct|nov)`;
/**
 * Spanish "mar" is also Tuesday: when a month follows its day ("mar 9 de febrero", "mar 9 feb"), when a month written the Spanish way
 * follows its days ("mar 9–11 de febrero", "mar 9–11 feb"), or when a Spanish weekday ends its range. "Mar 9 – 14 April" and "Mar 9 – Sun 14 April" are March.
 */
const NOT_TUESDAY = `(?!${ci("mar")}\\.?\\s+${DAY}(?:\\s+(?:de\\s+)?${MONTH}${R}|${DAY_TAIL}\\s+(?:de\\s+${MONTH}|${ES_MONTH})${R}|${untilDay(ES_DAYNAME)}))`;
const YEAR = `(?:\\.?,?\\s*(?:de\\s+)?${D}{4})?`;
const MONTH_FIRST = `${NOT_TUESDAY}${MONTH}\\.?\\s*${DAY}${LIST_TAIL}${YEAR}`; // Nov 8, Nov 8–18, Nov 15th, Nov 8, 2026
const DAY_FIRST = `${DAY}${DAY_TAIL}\\s*(?:(?:de|of)\\s+)?${MONTH}${YEAR}`; // 9 Nov, 8–11 de noviembre

const CUR = "(?:US\\$|CA?\\$|A\\$|NZ\\$|MX\\$|\\$|¥|￥|€|£)";
// Every ISO currency code the runtime knows (src/shared/currencies.ts), and RMB, the common name for one of them.
const CODE = `(?:${[...isoCurrencies(), "RMB"].join("|")})`;
const NUM = `${D}(?:[0-9０-９,，]*${D})?(?:[.．]${D}+)?`;
const AMOUNT_RANGE = `(?:\\s?${DASH}\\s?${CUR}?\\s?${NUM})?`;
const AMPM = "[aApP]\\.?\\s?[mM]\\.?";
const CLOCK = `${D}{1,2}(?:[:：]${D}{2})?`;
/** Never the hour of a time: "T2 08:30" is a terminal and a time, not flight T2 08. */
const NOT_HOUR = `(?![:：]${D})`;
const LOWER_AIRLINE = "(?:ac|ca|cx|cz|fm|ho|hu|mf|mu|sc|zh|3u)";

// These labels identify places, not ordinary quantities. Keep their number(s) protected while the
// model translates the label, then compare the kind too: Line 10 cannot become Exit 10.
const NAV_LABELS = {
  line: "lines?|l[ií]neas?",
  exit: "exits?|salidas?",
  gate: "(?:boarding )?gates?|puertas?(?: de embarque)?",
  room: "rooms?|habitaci[oó]n|habitaciones|cuartos?",
  platform: "platforms?|and[eé]n|andenes|plataformas?",
  terminal: "terminals?|terminales?",
};
// A list after a label must stop before another kind of fact or an ordinary quantity.
const NAV_QUANTITY = ci("tickets?|passengers?|children|kids?|adults?|bags?|suitcases?|stops?|seats?|boletos?|billetes?|pasajeros?|ni[nñ]os?|adultos?|maletas?|paradas?|asientos?");
const NAV_TAIL = `(?![-－/]${D}{2}[-－/]${D}{2}${R}|[%％.:：]${D}|[%％]|\\s+(?:${NAV_QUANTITY})${R}|\\s?${AMPM}${R}|\\s+(?:(?:de|of)\\s+)?${MONTH}${R}|\\s?(?:${CODE}|yuan|kuai|元|块)${R})${NOT_QUANTITY}`;
const NAV_ID = `[A-Za-zＡ-Ｚａ-ｚ]?${D}+[A-Za-zＡ-Ｚａ-ｚ]?${R}${NAV_TAIL}`;
const NAV_RANGE = `${NAV_ID}(?:\\s*(?:${DASH}|${ci("to|through|a|al")})\\s*${NAV_ID})?`;
const NAV_IDS = `${NAV_RANGE}(?:\\s*(?:[,/&]|${ci("and|y")})\\s*${NAV_RANGE})*`;
const NAV_KINDS = Object.entries(NAV_LABELS).map(([kind, label]) => ({ kind, pattern: new RegExp(`^(?:${label.replace(/ /g, "\\s+")})$`, "iu") }));
// Capture the label rather than repeating the identifier grammar for every kind. Repetition makes
// V8's first match/tiering take seconds even on a short message without any navigation identifiers.
const NAV_FACT = `(?<=${L}(?<navLabel>${ci(Object.values(NAV_LABELS).join("|")).replace(/ /g, "\\s+")})\\s+(?:(?:no\\.?|n[º°]|#)\\s*)?)(?<navigation>${NAV_IDS})`;

const AMPM_FACT = `${L}(?:${CLOCK}\\s?(?:${AMPM})?\\s?${DASH}\\s?)?${CLOCK}\\s?${AMPM}${R}`;

// Order matters: at the same position an earlier kind wins (a URL before the time inside it).
const FACT = new RegExp(
  [
    `(?:https?://|www\\.)[^\\s<>"，。）】]+[^\\s<>"，。）】.,;:!?)]`,
    `[\\w.+-]+@[\\w-]+\\.[\\w.-]*\\w`,
    `${L}${D}{4}[-－/]${D}{2}[-－/]${D}{2}${R}`, // ISO date
    `${L}${MONTH_FIRST}${R}`,
    RANGE_START, // the 9 of "Tue 9 – Sun 14 February"
    `${L}${DAY_FIRST}${R}`,
    `(?<=${L}${WEEKDAY}\\.?\\s)${D}{1,2}[-/]${D}{1,2}${R}`, // Sun 11-15, Sun 11/15
    `${L}(?:${CUR}\\s?|${CODE}\\s?)${NUM}${AMOUNT_RANGE}`, // ¥300-500, ¥ 300, XAB 80
    `${L}${NUM}${AMOUNT_RANGE}\\s?(?:${CODE}|yuan|kuai|元|块)${R}`, // 300 yuan
    AMPM_FACT, // 3 pm, 4-5 pm, 9am–5pm
    `${L}${D}{1,2}[:：]${D}{2}${R}`, // 14:30
    `\\+${D}[0-9０-９\\s().-]{6,}${D}`, // +86 10 6512 3456
    `${L}1[3-9]${D}{9}${R}`, // an 11-digit mobile number
    `${L}1[3-9]${D}[-\\s]${D}{4}[-\\s]${D}{4}${R}`, // 138 1234 5678
    `${L}0${D}{2,3}[-\\s]${D}{7,8}${R}`,
    `${L}0${D}{2,3}[-\\s]${D}{3,4}[-\\s]${D}{4}${R}`, // 010 6512 3456
    `${L}\\(0?${D}{2,4}\\)\\s?${D}{3,4}[-\\s]?${D}{4}${R}`,
    `${L}${D}{3}[-.\\s]${D}{3}[-.]${D}{4}${R}`,
    NAV_FACT,
    `${L}(?:[A-Z]{2}\\s?|[A-Z][0-9]|[0-9][A-Z]\\s?)${D}{2,4}${NOT_HOUR}${R}`, // CX367, 3U8888
    `${L}${LOWER_AIRLINE}${D}{3,4}${R}`, // mu740
    `${L}[GDCZTKYSL]${D}{1,4}${NOT_HOUR}${R}`, // G87, T3
    `(?<=(?:[Cc]onfirmation|[Bb]ooking|[Rr]ef(?:erence)?|PNR|[Oo]rder|[Tt]icket)(?:\\s+(?:number|no\\.?|code))?\\s*[#:：]\\s*)[A-Z0-9][A-Z0-9-]{3,}${R}`,
    `${L}(?=[A-Z0-9]*[A-Z])(?=[A-Z0-9]*[0-9])[A-Z0-9]{5,}${R}`, // A1B2C3
    `${L}${D}{7,}${R}`,
  ].join("|"),
  "gu",
);
const IS_MONTH_DATE = new RegExp(`^(?:${MONTH_FIRST}|${DAY_FIRST})$`, "u");
const IS_AMPM = new RegExp(`^${AMPM_FACT}$`, "u");

const PLACEHOLDER = /\{\{F(\d+)\}\}/g;
/** A placeholder the model mangled: wrong braces, full-width, spaced out, lower-case. */
const MANGLED = /[{｛]{1,2}\s*[FfＦｆ]\s*[\d０-９]+\s*[}｝]{1,2}/;

const MONTHS: Record<string, number> = { jan: 1, ene: 1, feb: 2, mar: 3, apr: 4, abr: 4, may: 5, jun: 6, jul: 7, aug: 8, ago: 8, sep: 9, set: 9, oct: 10, nov: 11, dec: 12, dic: 12 };
const ES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const ES_SHORT = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
const EN = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const EN_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** `long` is the full month name. May always is: "1 may" is not read as a date (MONTH), so a restored one would be refused. */
type MonthDate = { month: number; days: number[]; ranges: boolean[]; year?: number; long: boolean };

/** A month-name date as values. ranges[i] says day i+1 ends a range ("15–18") rather than listing ("15 y 18"). */
function parseMonthDate(raw: string): MonthDate | null {
  const s = raw.normalize("NFKC");
  if (!IS_MONTH_DATE.test(s)) return null;
  const name = [...s.matchAll(/\p{L}{3,}/gu)].map((m) => m[0]).find((w) => MONTHS[w.slice(0, 3).toLowerCase()]);
  if (!name) return null;
  const year = s.match(/\d{4}/)?.[0];
  const body = year ? s.replace(year, "") : s;
  const days: number[] = [];
  const ranges: boolean[] = [];
  let last = -1;
  for (const m of body.matchAll(/\d{1,2}/g)) {
    if (last >= 0) ranges.push(/[-–—－~〜]|\b(?:al?|to|through)\b/u.test(body.slice(last, m.index)));
    days.push(Number(m[0]));
    last = m.index + m[0].length;
  }
  const lower = name.toLowerCase();
  return { month: MONTHS[lower.slice(0, 3)], days, ranges, year: year ? Number(year) : undefined, long: lower.length > 4 || ["may", "june", "july"].includes(lower) };
}

function renderDays(d: MonthDate, and: string): string {
  let out = String(d.days[0]);
  d.days.slice(1).forEach((day, i) => {
    out += d.ranges[i] ? `–${day}` : `${i === d.days.length - 2 ? ` ${and} ` : ", "}${day}`;
  });
  return out;
}

/** Writes a month-name date for the reader, in the source's short or long form; anything else is unchanged. */
function localize(raw: string, lang?: Lang): string {
  const d = lang && parseMonthDate(raw);
  if (!d) return raw;
  const i = d.month - 1;
  if (lang === "en") return `${d.long ? EN[i] : EN_SHORT[i]} ${renderDays(d, "and")}${d.year ? `, ${d.year}` : ""}`;
  return d.long ? `${renderDays(d, "y")} de ${ES[i]}${d.year ? ` de ${d.year}` : ""}` : `${renderDays(d, "y")} ${ES_SHORT[i]}${d.year ? ` ${d.year}` : ""}`;
}

type Lang = "en" | "es-MX";

/** The protected facts in plain text, in order. Spelling is exact: 14:30 and 14：30 are different. */
export const factsIn = (s: string): string[] => s.match(FACT) ?? [];

/** Values and ranges are exact; translated labels, list conjunctions and width variants may differ. */
function navigationKeys(m: RegExpMatchArray): string[] | null {
  const label = m.groups?.navLabel;
  const kind = label && NAV_KINDS.find((k) => k.pattern.test(label))?.kind;
  if (!kind) return null;
  return m[0].normalize("NFKC").toUpperCase()
    .split(/\s*(?:[,/&]|\bAND\b|\bY\b)\s*/u)
    .map((id) => `navigation ${kind} ${id.replace(/\s*(?:[-–—~〜]|\bTO\b|\bTHROUGH\b|\bA\b|\bAL\b)\s*/gu, "–").replace(/\s/g, "")}`);
}

/** What a fact is compared by, including a navigation identifier's kind. */
function factKeys(s: string): string[] {
  const keys: string[] = [];
  for (const m of s.matchAll(FACT)) {
    const navigation = navigationKeys(m);
    if (navigation) {
      keys.push(...navigation);
      continue;
    }
    const d = parseMonthDate(m[0]);
    if (d) keys.push(`date ${d.month} ${d.days.join(",")} ${d.ranges.join(",")} ${d.year ?? ""}`);
    else keys.push(IS_AMPM.test(m[0]) ? m[0].replace(/[\s.]/g, "").toLowerCase() : m[0]);
  }
  return keys;
}

/** Same facts, same number of times, any order. */
export function sameFacts(source: string, out: string): boolean {
  const key = (s: string) => factKeys(s).sort().join("\u0000");
  return key(source) === key(out);
}

/** A fact's key as a refusal may print it: times, dates and platforms as they are; an amount, a number, an address or a code by its kind only. */
const shown = (key: string) => (/^(?:date|navigation) |^\d{1,2}[:：]\d{2}$|^\d{4}-\d{2}-\d{2}$|^[\d:–-]+[ap]m$/.test(key) ? `"${key}"` : "an amount, number, address or code");

/** Which facts differ, for the line that says why a translation was refused: "" when both have the same ones (one moved to another line). */
export function factsDiff(source: string, out: string): string {
  const only = (a: string[], b: string[]) => {
    const left = [...b];
    return a.filter((k) => {
      const i = left.indexOf(k);
      if (i >= 0) left.splice(i, 1);
      return i < 0;
    });
  };
  const s = factKeys(source);
  const o = factKeys(out);
  return [["source", only(s, o)] as const, ["translation", only(o, s)] as const].flatMap(([where, keys]) => (keys.length ? [`only in the ${where}: ${keys.map(shown).join(", ")}`] : [])).join("; ");
}

/** Every source fact remains; extra dates/times are allowed, but navigation identifiers must match exactly. */
export function factsKept(source: string, out: string): boolean {
  const sourceKeys = factKeys(source);
  const left = factKeys(out);
  const navigation = (keys: string[]) => keys.filter((k) => k.startsWith("navigation ")).sort().join("\u0000");
  if (navigation(sourceKeys) !== navigation(left)) return false;
  for (const k of sourceKeys) {
    const i = left.indexOf(k);
    if (i < 0) return false;
    left.splice(i, 1);
  }
  return true;
}

/** A leftover placeholder in finished text means a restore went wrong, or a poisoned entry. */
export const hasPlaceholder = (s: string) => MANGLED.test(s);

/** Replaces each fact with a placeholder, numbering from `facts.length` (one block can hold many text nodes). */
export function protectFacts(text: string, facts: string[]): string {
  return text.replace(FACT, (m) => {
    facts.push(m);
    return `{{F${facts.length - 1}}}`;
  });
}

/** Puts the source's facts back. Each must appear exactly once, or the answer can't be trusted. */
export function restoreFacts(out: string, facts: string[], opts: { escape?: (s: string) => string; lang?: Lang } = {}): { text: string } | { why: string } {
  const seen = new Set<number>();
  for (const m of out.matchAll(PLACEHOLDER)) {
    const n = Number(m[1]);
    if (n >= facts.length) return { why: `unknown placeholder ${m[0]}` };
    if (seen.has(n)) return { why: `duplicated placeholder ${m[0]}` };
    seen.add(n);
  }
  if (seen.size !== facts.length) return { why: "missing placeholder" };
  const escape = opts.escape ?? ((s: string) => s);
  const text = out.replace(PLACEHOLDER, (_, n: string) => escape(localize(facts[Number(n)], opts.lang)));
  if (hasPlaceholder(text)) return { why: "altered placeholder" };
  return { text };
}
