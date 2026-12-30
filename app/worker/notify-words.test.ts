/** Every notification's words, said aloud in every language: none missing, none too long for a phone, plurals right, the app's own words. */
import { describe, expect, it } from "vitest";
import { LANGS, type Lang } from "../src/shared/languages";
import { NOTIFY_KINDS } from "../src/shared/notify";
import { clip, type ExploreCounts, NOTIFY_WORDS, type Outcome, type PassRule, say, type Words } from "./notify-words";

/** Phones cut a title at about 40 characters and show about 110 of a body; a little room for a long count or date. */
const TITLE_MAX = 42;
/** With a name of ordinary length ... */
const BODY_MAX = 135;
/** ... and with the longest name the triggers quote together with a full date and time (a phone shows it over more lines). */
const BODY_CEILING = 160;

/** A proposal's or an item's name of ordinary length. */
const TYPICAL = "Swap the island and market days";
/** Data as long as the triggers let it be (worker/notify-triggers.ts clips names to 50). */
const NAME = clip("Swap the island day and the market day around so the ferry works", 50);
const SHORT = "Packing list";
const WHEN: Record<Lang, string> = { en: "Fri, Feb 12, 18:00 Portugal time", "es-MX": "vie, 12 feb, 18:00 hora de Portugal" };
const DATE: Record<Lang, string> = { en: "Fri, Feb 12", "es-MX": "vie, 12 feb" };
const LIST = clip("Book the airport transfer · Travel insurance · Download the offline maps · Passport copies", 70);

/** An option's name as long as the trigger lets it be (worker/notify-triggers.ts clips it to 30), and one of ordinary length. */
const PLACE = clip("The Old Harbour Smokehouse and Oyster Rooms", 30);
const PLACE_TYPICAL = "Corner Noodles";
/**
 * What a run can find, as the trigger says it: two names when one list has news, one when two do, none with more (the counts fill the
 * line). The last is the most a run can be told about at its longest.
 */
const explore = (place: string): [ExploreCounts, string[]][] => [
  [{ food: 1, things: 0, shops: 0, hotels: 0 }, [place]],
  [{ food: 12, things: 0, shops: 0, hotels: 0 }, [place, place]],
  [{ food: 0, things: 0, shops: 0, hotels: 12 }, [place, place]],
  [{ food: 3, things: 2, shops: 0, hotels: 0 }, [place]],
  [{ food: 12, things: 0, shops: 0, hotels: 12 }, [place]],
  [{ food: 0, things: 1, shops: 1, hotels: 0 }, []],
  [{ food: 12, things: 12, shops: 12, hotels: 12 }, []],
];

interface Said {
  /** The templates it reads, as paths into the words (`document.added.title`). */
  uses: string[];
  title: string;
  body: string;
  digest?: string;
  /** About money, a deadline or something that went wrong: no exclamation mark. */
  sober?: boolean;
  /** Held-back digests have a title only. */
  titleOnly?: boolean;
}

const OUTCOMES: Outcome[] = ["decided", "passed", "declined", "expired"];
const RULES: PassRule[] = ["all", "majority", "silence"];

/** Every notification the Worker can send, with every branch of its words. */
function everything(w: Words, lang: Lang, name: string = NAME): Said[] {
  const when = WHEN[lang];
  const out: Said[] = [];
  const a = w.approval;
  out.push({ uses: ["approval.owner.title", "approval.owner.body", "approval.owner.digest"], title: a.owner.title, body: a.owner.body(name), digest: a.owner.digest(NAME) });
  for (const choice of [true, false]) {
    for (const at of [when, null]) {
      out.push({ uses: ["approval.opened.title", "approval.opened.choose", "approval.opened.digest"], title: a.opened.title(choice), body: a.opened.choose(name, at), digest: a.opened.digest(NAME, choice), sober: true });
      for (const rule of RULES) out.push({ uses: ["approval.opened.approve"], title: a.opened.title(choice), body: a.opened.approve(name, at, rule), sober: true });
      out.push({ uses: ["approval.closing.title", "approval.closing.body", "approval.closing.digest"], title: a.closing.title(choice), body: a.closing.body(name, at, choice), digest: a.closing.digest(NAME, choice), sober: true });
    }
  }
  for (const at of [when, null]) out.push({ uses: ["approval.waiting.title", "approval.waiting.body", "approval.waiting.digest"], title: a.waiting.title, body: a.waiting.body(name, at), digest: a.waiting.digest(NAME), sober: true });
  for (const o of OUTCOMES) out.push({ uses: ["approval.outcome.title", "approval.outcome.body", "approval.outcome.digest"], title: a.outcome.title(o), body: a.outcome.body(name, o), digest: a.outcome.digest(NAME, o), sober: o === "declined" || o === "expired" });
  for (const q of ["", "Which Saturday did you mean?"]) out.push({ uses: ["question.title", "question.body", "question.digest"], title: w.question.title, body: w.question.body(NAME, q), digest: w.question.digest(NAME) });
  out.push({ uses: ["question.sharerTitle", "question.body", "question.digest"], title: w.question.sharerTitle, body: w.question.body(NAME, "Which Saturday did you mean?"), digest: w.question.digest(NAME) });
  out.push({ uses: ["idea.inPlan.title", "idea.inPlan.body", "idea.inPlan.digest"], title: w.idea.inPlan.title, body: w.idea.inPlan.body(NAME), digest: w.idea.inPlan.digest(NAME) });
  for (const reason of ["", "It is closed that week"]) out.push({ uses: ["idea.declined.title", "idea.declined.body", "idea.declined.digest"], title: w.idea.declined.title, body: w.idea.declined.body(NAME, reason), digest: w.idea.declined.digest(NAME), sober: true });
  for (const soon of [true, false]) out.push({ uses: ["booking.cancel.title", "booking.cancel.body", "booking.cancel.digest"], title: w.booking.cancel.title(soon), body: w.booking.cancel.body(NAME, DATE[lang]), digest: w.booking.cancel.digest(NAME), sober: true });
  out.push({ uses: ["booking.toBook.title", "booking.toBook.body", "booking.toBook.digest"], title: w.booking.toBook.title, body: w.booking.toBook.body(name, DATE[lang]), digest: w.booking.toBook.digest(NAME), sober: true });
  for (const hotel of [true, false]) out.push({ uses: ["booking.payDue.title", "booking.payDue.body", "booking.payDue.digest"], title: w.booking.payDue.title(hotel), body: w.booking.payDue.body(NAME), digest: w.booking.payDue.digest(NAME), sober: true });
  for (const snippet of ["", "Duck was great"]) out.push({ uses: ["journal.one.title", "journal.one.body", "journal.one.digest"], title: w.journal.one.title, body: w.journal.one.body("Blair", snippet), digest: w.journal.one.digest("Blair") });
  for (const n of [1, 2, 12]) out.push({ uses: ["journal.many.title", "journal.many.body", "journal.many.digest"], title: w.journal.many.title(n), body: w.journal.many.body("Alex, Blair, Casey"), digest: w.journal.many.digest(n) });
  for (const title of [NAME, ""]) {
    out.push({ uses: ["document.added.title", "document.added.body", "document.added.digest"], title: w.document.added.title, body: w.document.added.body(title), digest: w.document.added.digest(title || SHORT) });
    out.push({ uses: ["document.updated.title", "document.updated.body", "document.updated.digest"], title: w.document.updated.title, body: w.document.updated.body(title), digest: w.document.updated.digest(title || SHORT) });
    out.push({ uses: ["document.changed"], title: w.document.updated.title, body: w.document.changed(title, SHORT) });
  }
  for (const [c, names] of explore(name === TYPICAL ? PLACE_TYPICAL : PLACE)) out.push({ uses: ["explore.found.title", "explore.found.body", "explore.found.digest"], title: w.explore.found.title, body: w.explore.found.body(c, names), digest: w.explore.found.digest(c) });
  for (const n of [1, 2, 12]) {
    out.push({ uses: ["prep.finalWeek.title", "prep.finalWeek.body"], title: w.prep.finalWeek.title(n), body: w.prep.finalWeek.body(n === 1 ? SHORT : LIST, n), sober: true });
    out.push({ uses: ["prep.overdue.title", "prep.overdue.body", "prep.overdue.digest"], title: w.prep.overdue.title(n), body: w.prep.overdue.body(n === 1 ? NAME : LIST, n), digest: w.prep.overdue.digest(n === 1 ? NAME : LIST, n), sober: true });
  }
  for (const [stops, costs, photos] of [[1, true, true], [3, false, false], [0, true, false], [0, false, true]] as const) out.push({ uses: ["wrapUp.title", "wrapUp.body"], title: w.wrapUp.title, body: w.wrapUp.body(stops, costs, photos) });
  out.push({ uses: ["familyRequest.title", "familyRequest.body"], title: w.familyRequest.title, body: w.familyRequest.body("Alexandra Longname-Smith", "Grandma Josephine Longname"), sober: true });
  out.push({ uses: ["test.title", "test.body"], title: w.test.title, body: w.test.body });
  for (const kind of Object.keys(w.held) as (keyof Words["held"])[]) for (const n of [2, 12]) out.push({ uses: [`held.${kind}`], title: w.held[kind](n), body: "", titleOnly: true });
  return out;
}

/** Every template's path: each string and each function in the words. */
function paths(node: unknown, at = ""): string[] {
  if (typeof node === "string" || typeof node === "function") return [at];
  return Object.entries(node as Record<string, unknown>).flatMap(([k, v]) => paths(v, at ? `${at}.${k}` : k));
}

describe("notification words", () => {
  it("every language the app has holds every template: add the missing ones to worker/notify-words.ts", () => {
    expect(Object.keys(NOTIFY_WORDS).sort()).toEqual([...LANGS].sort());
    const source = paths(NOTIFY_WORDS.en).sort();
    for (const lang of LANGS) expect(paths(NOTIFY_WORDS[lang]).sort(), lang).toEqual(source);
    // `say` gives a text in each of them.
    expect(Object.keys(say((w) => w.test.title)).sort()).toEqual([...LANGS].sort());
  });

  it("this test says every template (a new one needs its line in `everything`)", () => {
    const said = new Set(everything(NOTIFY_WORDS.en, "en").flatMap((s) => s.uses));
    expect(paths(NOTIFY_WORDS.en).filter((p) => !said.has(p))).toEqual([]);
  });

  it("there is a held-back title for every kind that can be held back", () => {
    // The wrap-up and a family request are never held (dropped at night; sent at once), so they have none.
    const held = Object.keys(NOTIFY_WORDS.en.held);
    expect(NOTIFY_KINDS.filter((k) => k !== "wrap-up" && k !== "family-request")).not.toHaveLength(0);
    for (const kind of NOTIFY_KINDS.filter((k) => k !== "wrap-up" && k !== "family-request")) expect(held, kind).toContain(kind);
  });

  for (const lang of LANGS) {
    describe(lang, () => {
      const all = everything(NOTIFY_WORDS[lang], lang);

      it("says something for every notification, with no hole where a value should be", () => {
        expect(all).not.toHaveLength(0);
        for (const s of all) {
          const where = `${s.uses[0]}: ${s.title} | ${s.body}`;
          expect(s.title.trim(), where).not.toBe("");
          expect(s.titleOnly || s.body.trim() !== "", where).toBe(true);
          for (const text of [s.title, s.body, s.digest ?? ""]) {
            expect(text, where).not.toMatch(/undefined|null|NaN|\[object|\$\{/);
            expect(text, where).not.toMatch(/\s{2,}|\s[.,;:!?]|\.\.|…\./);
            expect(text, where).toBe(text.trim());
          }
        }
      });

      it("fits a phone: a title of about 40 characters with no data in it, a body of about 110", () => {
        const sentences = everything(NOTIFY_WORDS[lang], lang, TYPICAL);
        expect(sentences).not.toHaveLength(0);
        for (const s of sentences) {
          expect(s.title.length, s.title).toBeLessThanOrEqual(TITLE_MAX);
          expect(s.body.length, s.body).toBeLessThanOrEqual(BODY_MAX);
        }
        expect(all).not.toHaveLength(0);
        for (const s of all) {
          expect(s.body.length, s.body).toBeLessThanOrEqual(BODY_CEILING);
          // The thing itself is in the body, never in the title.
          for (const data of [NAME, SHORT, "Blair", "Longname", "Portugal"]) expect(s.title, s.title).not.toContain(data);
        }
      });

      it("is friendly without shouting: one exclamation at most, none about money, deadlines or a no; no emoji", () => {
        expect(all).not.toHaveLength(0);
        for (const s of all) {
          const text = `${s.title} ${s.body}`;
          expect((text.match(/!/g) ?? []).length, text).toBeLessThanOrEqual(s.sober ? 0 : 1);
          expect(text, text).not.toMatch(/\p{Extended_Pictographic}/u);
        }
      });

      it("uses the app's own words for deciding: never 'vote'", () => {
        expect(all).not.toHaveLength(0);
        for (const s of all) expect(`${s.title} ${s.body} ${s.digest ?? ""}`).not.toMatch(/\bvot(e|es|ed|ing|a|ar|o|ación|aciones)\b/i);
      });
    });
  }

  it("counts read right for one and for many", () => {
    const { en } = NOTIFY_WORDS;
    const es = NOTIFY_WORDS["es-MX"];
    expect([1, 2].map(en.prep.finalWeek.title)).toEqual(["1 thing to finish before the trip", "2 things to finish before the trip"]);
    expect([1, 2].map(es.prep.finalWeek.title)).toEqual(["1 pendiente antes del viaje", "2 pendientes antes del viaje"]);
    expect([1, 3].map(en.prep.overdue.title)).toEqual(["A Prepare task is overdue", "3 Prepare tasks are overdue"]);
    expect([1, 3].map(es.prep.overdue.title)).toEqual(["Un pendiente de Preparativos se atrasó", "3 pendientes de Preparativos atrasados"]);
    expect(en.prep.finalWeek.body("Passport", 1)).toBe("Passport. Tick it off in Prepare.");
    expect(en.prep.finalWeek.body("Passport · Visa", 2)).toBe("Passport · Visa. Tick them off in Prepare.");
    expect(es.prep.finalWeek.body("Pasaporte", 1)).toBe("Pasaporte. Márcalo como listo en Preparativos.");
    expect(es.prep.finalWeek.body("Pasaporte · Visa", 2)).toBe("Pasaporte · Visa. Márcalos como listos en Preparativos.");
    // A list cut short keeps its ellipsis and gets no full stop after it.
    expect(en.prep.overdue.body("Passport · Vis…", 2)).toBe("Passport · Vis… Tick them off in Prepare once they're done.");
    expect([1, 4].map(en.journal.many.title)).toEqual(["1 new post in the Journal", "4 new posts in the Journal"]);
    expect([1, 4].map(es.journal.many.title)).toEqual(["1 publicación nueva en el Diario", "4 publicaciones nuevas en el Diario"]);
    expect(en.wrapUp.body(1, false, false)).toBe("1 stop to mark");
    expect(es.wrapUp.body(2, true, false)).toBe("2 paradas por marcar, gastos por agregar");
  });

  it("new places are counted by list, 'new' said once, and named as the owner asked (decided 2026-12-10)", () => {
    const { en } = NOTIFY_WORDS;
    const es = NOTIFY_WORDS["es-MX"];
    const c = (food: number, things: number, shops = 0, hotels = 0): ExploreCounts => ({ food, things, shops, hotels });
    expect(say((w) => w.explore.found.title)).toEqual({ en: "New places in Explore", "es-MX": "Hay lugares nuevos en Explorar" });
    expect(en.explore.found.body(c(3, 2), ["Corner Noodles"])).toBe("3 new places to eat and 2 things to do, including Corner Noodles. Have a look and react to your favourites.");
    expect(es.explore.found.body(c(3, 2), ["Corner Noodles"])).toBe("3 lugares nuevos para comer y 2 cosas que hacer, como Corner Noodles. Échales un ojo y reacciona a tus favoritos.");
    expect(en.explore.found.body(c(1, 0), ["Corner Noodles", "Quay Bakery"])).toBe("1 new place to eat, including Corner Noodles and Quay Bakery. Have a look and react to your favourites.");
    expect(es.explore.found.body(c(1, 0), ["Corner Noodles", "Quay Bakery"])).toBe("1 lugar nuevo para comer, como Corner Noodles y Quay Bakery. Échales un ojo y reacciona a tus favoritos.");
    expect(en.explore.found.body(c(0, 1, 1, 1), [])).toBe("1 new thing to do, 1 shop and 1 place to stay. Have a look and react to your favourites.");
    expect(es.explore.found.body(c(0, 1, 1, 1), [])).toBe("1 cosa nueva que hacer, 1 tienda y 1 lugar para hospedarse. Échales un ojo y reacciona a tus favoritos.");
    expect(en.explore.found.body(c(0, 0, 2, 2), [])).toBe("2 new shops and 2 places to stay. Have a look and react to your favourites.");
    expect(es.explore.found.body(c(0, 0, 2, 2), [])).toBe("2 tiendas nuevas y 2 lugares para hospedarse. Échales un ojo y reacciona a tus favoritos.");
    // A name cut short keeps its ellipsis and gets no full stop after it.
    expect(en.explore.found.body(c(1, 0), ["The Old Harbour Smokehouse an…"])).toBe("1 new place to eat, including The Old Harbour Smokehouse an… Have a look and react to your favourites.");
    expect(en.explore.found.digest(c(3, 2))).toBe("New in Explore: 3 places to eat and 2 things to do");
    expect(es.explore.found.digest(c(3, 2))).toBe("Nuevo en Explorar: 3 lugares para comer y 2 cosas que hacer");
  });

  it("Spanish is its own text, not the English left in place", () => {
    const en = everything(NOTIFY_WORDS.en, "en");
    const es = everything(NOTIFY_WORDS["es-MX"], "es-MX");
    expect(es).toHaveLength(en.length);
    expect(en).not.toHaveLength(0);
    en.forEach((s, i) => {
      expect(es[i].title, s.title).not.toBe(s.title);
      const sameInBoth = s.titleOnly || s.uses.includes("question.body") || s.uses.includes("idea.declined.body") || s.uses.includes("journal.one.body") || s.uses.includes("document.changed");
      expect(sameInBoth || es[i].body !== s.body, s.body).toBe(true);
    });
  });

  it("the owner's example reads as asked: what happened in the title, the document's own title in the body", () => {
    expect(say((w) => w.document.added.title)).toEqual({ en: "New document added", "es-MX": "Hay un documento nuevo" });
    expect(say((w) => w.document.added.body("Packing list"))).toEqual({
      en: '"Packing list" has been added. Open it once with signal to keep it on your phone.',
      "es-MX": 'Se agregó "Packing list". Ábrelo una vez con señal para tenerlo en tu celular.',
    });
  });
});
