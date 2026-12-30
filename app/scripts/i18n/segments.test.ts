import { describe, expect, it, vi } from "vitest";
import { factsDiff, factsIn, sameFacts } from "../../src/shared/facts";
import { applyOverrides, MAX_TRIES, toTranslate, translateBatch, usableCached } from "./pipeline";
import { systemPrompt } from "./run";
import { applyTranslations, collect, hashOf, mapBundle, problem, splitHtml, translatable } from "./segments";
import { checkTranslation, protectSegment, restoreSegment } from "./trusted";

const SALT = "test";

describe("splitHtml", () => {
  it("splits top-level blocks and joins back to the same page", () => {
    const html = '<h2 id="now">Now</h2>\n<p>Book the <a href="/hotels">hotel</a>.</p>\n<ul><li>One</li></ul>';
    const parts = splitHtml(html);
    expect(parts.filter((p) => p.trim())).toHaveLength(3);
    expect(parts.join("")).toBe(html);
  });
});

describe("collect / apply", () => {
  const bundle = {
    hotels: [{ id: "bj-yard", name_en: "Peking Yard", name_local: "北京小院", notes: "Quiet courtyard", est_local_night: "700-950", status: "chosen" }],
    pages: [{ slug: "prepare/checklist", title: "Prep checklist", html: '<h2 id="now">Now</h2>\n<p>2026-11-15</p>\n<p>Pack layers</p>' }],
  };

  it("finds only readable text, once each", () => {
    const texts = collect([bundle, bundle], SALT).map((s) => s.text);
    expect(texts).toEqual(["Peking Yard", "Quiet courtyard", "Prep checklist", '<h2 id="now">Now</h2>', "<p>Pack layers</p>"]);
  });

  it("swaps in translations and leaves the rest alone", () => {
    const done = new Map([
      [hashOf("Quiet courtyard", SALT), "Courtyard tranquilo"],
      [hashOf('<h2 id="now">Now</h2>', SALT), '<h2 id="now">Ahora</h2>'],
    ]);
    const es = applyTranslations(bundle, SALT, done) as typeof bundle;
    expect(es.hotels[0]).toMatchObject({ id: "bj-yard", name_en: "Peking Yard", notes: "Courtyard tranquilo", name_local: "北京小院", est_local_night: "700-950" });
    expect(es.pages[0].html).toBe('<h2 id="now">Ahora</h2>\n<p>2026-11-15</p>\n<p>Pack layers</p>');
    expect(es.pages[0].slug).toBe("prepare/checklist");
  });

  it("never touches keys outside the lists", () => {
    const seen: string[] = [];
    mapBundle({ id: "Some Id", url: "https://x.com/a b", status: "chosen", city: "Northgate" }, (t) => (seen.push(t), t));
    expect(seen).toEqual([]);
  });
});

describe("translatable", () => {
  it("skips Chinese, numbers and urls", () => {
    expect(translatable("北京市朝阳区")).toBe(false);
    expect(translatable("2500-3500")).toBe(false);
    expect(translatable("https://trip.com/x")).toBe(false);
    expect(translatable("Cold and dry")).toBe(true);
  });
});

describe("problem", () => {
  it("accepts a faithful translation", () => {
    expect(problem('<p>See <a href="/map">the map</a> at 天坛 on 2026-11-16</p>', '<p>Mira <a href="/map">el mapa</a> en 天坛 el 2026-11-16</p>', true)).toBeNull();
  });
  it("rejects lost anchors, links, Chinese, dates and comments", () => {
    expect(problem('<h2 id="now">Now</h2>', '<h2 id="ahora">Ahora</h2>', true)).toBe("attributes changed");
    expect(problem('<p><a href="/a">x</a></p>', "<p>x</p>", true)).toBe("tags changed");
    expect(problem("Temple 天坛", "Templo", false)).toMatch(/Chinese/);
    expect(problem("By 2026-11-03", "Antes del 3 nov", false)).toBe("protected facts changed");
    expect(problem("<li>Pay <!-- travelers-only --></li>", "<li>Pagar</li>", true)).toBe("comments changed");
    expect(problem('<li data-task-id="t-1"><input type="checkbox" disabled="">Pack</li>', '<li data-task-id="t-2"><input type="checkbox" disabled="">Empacar</li>', true)).toBe("attributes changed");
  });
});

describe("F04: translated HTML is untrusted", () => {
  const src = '<p>Book the <a href="/hotels">hotel</a> by <strong>Friday</strong> at 天坛.</p>';
  const check = (out: string) => checkTranslation(src, out, true);

  it("keeps formatting and links, and only ever serializes the source's attributes", () => {
    const r = check("<p>Reserva el <a href='/hotels'>hotel</a> antes del <strong>viernes</strong> en 天坛.</p>");
    expect(r).toEqual({ text: '<p>Reserva el <a href="/hotels">hotel</a> antes del <strong>viernes</strong> en 天坛.</p>' });
  });

  it("allows Spanish word order around an inline tag", () => {
    const r = checkTranslation("<p>The <strong>red</strong> house</p>", "<p>La casa <strong>roja</strong></p>", true);
    expect(r).toEqual({ text: "<p>La casa <strong>roja</strong></p>" });
  });

  it.each([
    ["handler on the paragraph", '<p onclick="alert(1)">Reserva el <a href="/hotels">hotel</a> el <strong>viernes</strong> en 天坛.</p>'],
    ["unquoted handler", '<p>Reserva el <a href="/hotels" onmouseover=alert(1)>hotel</a> el <strong>viernes</strong> en 天坛.</p>'],
    ["upper-case single-quoted handler", "<p>Reserva el <a href='/hotels' ONCLICK='alert(1)'>hotel</a> el <strong>viernes</strong> en 天坛.</p>"],
    ["javascript url", '<p>Reserva el <a href="javascript:alert(1)">hotel</a> el <strong>viernes</strong> en 天坛.</p>'],
    ["entity-encoded url", '<p>Reserva el <a href="&#106;avascript:alert(1)">hotel</a> el <strong>viernes</strong> en 天坛.</p>'],
    ["added element", '<p>Reserva el <a href="/hotels">hotel</a> el <strong>viernes</strong> en 天坛.<img src=x onerror=alert(1)></p>'],
    ["swapped tag", '<p>Reserva el <b href="/hotels">hotel</b> el <strong>viernes</strong> en 天坛.</p>'],
    ["malformed nesting", '<p>Reserva el <a href="/hotels">hotel <strong>viernes</a></strong> en 天坛.</p>'],
    ["unclosed comment swallowing the tags", '<p>Reserva el <a href="/hotels">hotel</a> el <!-- <strong>viernes</strong> en 天坛.</p>'],
    ["text before the block", 'Claro: <p>Reserva el <a href="/hotels">hotel</a> el <strong>viernes</strong> en 天坛.</p>'],
    ["empty link", '<p>Reserva el <a href="/hotels"></a> el <strong>viernes</strong> en 天坛.</p>'],
  ])("rejects %s", (_, out) => {
    expect(check(out)).toHaveProperty("why");
  });

  it("escapes markup smuggled in as text instead of letting it through", () => {
    const r = checkTranslation("<p>Hello there</p>", "<p>Hola &lt;img src=x onerror=alert(1)&gt;</p>", true);
    expect(r).toEqual({ text: "<p>Hola &lt;img src=x onerror=alert(1)&gt;</p>" });
  });

  it("rejects an altered or dropped task id and task comment", () => {
    const task = '<li data-task-id="t-1"><input type="checkbox" disabled="">Pack<!-- task-id:t-1 --></li>';
    expect(problem(task, '<li data-task-id="t-2"><input type="checkbox" disabled="">Empacar<!-- task-id:t-1 --></li>', true)).toBe("attributes changed");
    expect(problem(task, '<li data-task-id="t-1"><input type="checkbox" disabled="">Empacar<!-- task-id:t-9 --></li>', true)).toBe("comments changed");
    expect(problem(task, '<li data-task-id="t-1"><input type="checkbox" disabled="">Empacar</li>', true)).toBe("comments changed");
  });

  it("keeps table structure and refuses text inside it", () => {
    const table = "<table><tr><td>Hello</td></tr></table>";
    expect(checkTranslation(table, "<table>\n<tr><td>Hola</td></tr></table>", true)).toEqual({ text: "<table><tbody><tr><td>Hola</td></tr></tbody></table>" });
    expect(problem(table, "<table>x<tr><td>Hola</td></tr></table>", true)).not.toBeNull();
  });

  it("a poisoned cached or override entry stays English at the last step", () => {
    const b = { pages: [{ html: "<p>Pack layers</p>" }, { notes: "Leave at 14:30" }] };
    const poisoned = new Map([
      [hashOf("<p>Pack layers</p>", SALT), '<p onclick="alert(1)">Empaca</p>'],
      [hashOf("Leave at 14:30", SALT), "Sal a las 18:30"],
    ]);
    expect(applyTranslations(b, SALT, poisoned)).toEqual(b);
  });
});

describe("F06: protected facts", () => {
  it("finds facts, and leaves ordinary numbers alone", () => {
    expect(factsIn("Leave 14:30 on CX367, ¥300-500, G87, 2026-11-15, Nov 15–18, +86 10 6512 3456, https://trip.com/x?a=1.")).toEqual([
      "14:30",
      "CX367",
      "¥300-500",
      "G87",
      "2026-11-15",
      "Nov 15–18",
      "+86 10 6512 3456",
      "https://trip.com/x?a=1",
    ]);
    expect(factsIn("3 nights for 2 people, 45–60 min, 10 km, 50% off, about 30-60 of them")).toEqual([]);
    expect(factsIn("Sun 11-15, 3 pm, Ref: ABCD12, 16 Nov")).toEqual(["11-15", "3 pm", "ABCD12", "16 Nov"]);
  });

  it("restores each placeholder from the source, in the model's order", () => {
    const p = protectSegment("Leave 14:30 on CX367 for ¥300", false);
    expect(p.wire).toBe("Leave {{F0}} on {{F1}} for {{F2}}");
    expect(restoreSegment("Por {{F2}} en {{F1}}, salida {{F0}}", p, false)).toEqual({ text: "Por ¥300 en CX367, salida 14:30" });
  });

  it("protects facts in text nodes only and leaves attributes alone", () => {
    const p = protectSegment('<p><a href="https://x.com/a">https://x.com/a</a> at <strong>14:30</strong></p>', true);
    expect(p.wire).toBe('<p><a href="https://x.com/a">{{F0}}</a> at <strong>{{F1}}</strong></p>');
    expect(restoreSegment('<p><strong>{{F1}}</strong> en <a href="https://x.com/a">{{F0}}</a></p>', p, true)).toHaveProperty("text");
  });

  it("restores a URL with & safely into HTML", () => {
    const src = '<p><a href="/x">https://x.com/?a=1&amp;b=2</a></p>';
    const p = protectSegment(src, true);
    const r = restoreSegment(p.wire, p, true) as { text: string };
    expect(checkTranslation(src, r.text, true)).toEqual({ text: src });
  });

  it.each([
    ["missing", "Salida {{F0}}"],
    ["duplicated", "Salida {{F0}} {{F0}} {{F1}}"],
    ["unknown", "Salida {{F0}} {{F1}} {{F2}}"],
    ["full-width braces", "Salida {{F0}} ｛｛F1｝｝"],
    ["respaced", "Salida {{F0}} {{ F1 }}"],
    ["single braces", "Salida {{F0}} {F1}"],
  ])("rejects a %s placeholder", (_, out) => {
    expect(restoreSegment(out, protectSegment("Leave 14:30 on CX367", false), false)).toHaveProperty("why");
  });

  it.each([
    ["time", "Leave 14:30", "Sal 18:30"],
    ["flight", "On CX367", "En CX368"],
    ["amount", "Costs ¥300", "Cuesta ¥900"],
    ["range end", "Costs ¥300-500", "Cuesta ¥300-900"],
    ["full-width time", "Leave 14:30", "Sal 14：30"],
    ["full-width digits", "Leave 14:30", "Sal １４:30"],
    ["iso date", "By 2026-11-15", "Antes del 2026-11-16"],
    ["month date", "On Nov 15", "El 16 de nov"],
    ["url", "See https://trip.com/a", "Ver https://trip.com/b"],
    ["phone", "Call +86 10 6512 3456", "Llama +86 10 6512 3457"],
    ["swap one of several", "CX367 then MU740 then G87", "CX367, luego MU741 y G87"],
    ["dropped duplicate", "14:30 and 14:30", "14:30"],
    ["leftover placeholder", "Leave 14:30", "Sal 14:30 {{F0}}"],
  ])("rejects a cached row that changed the %s", (_, src, out) => {
    expect(problem(src, out, false)).not.toBeNull();
  });

  it("accepts reordered facts and a fact split across tags, unchanged", () => {
    expect(problem("From 14:30 to 16:00", "Hasta 16:00 desde 14:30", false)).toBeNull();
    expect(problem("<p>At <strong>14:</strong>30</p>", "<p>A las <strong>14:</strong>30</p>", true)).toBeNull();
    expect(problem("<p>At <strong>14:</strong>30</p>", "<p>A las <strong>18:</strong>30</p>", true)).not.toBeNull();
  });

  it("checks facts between cells without joining them", () => {
    const t = "<table><tr><td>14:30</td><td>16:00</td></tr></table>";
    expect(problem(t, "<table><tr><td>14:30</td><td>18:00</td></tr></table>", true)).not.toBeNull();
    expect(problem(t, t, true)).toBeNull();
  });
});

describe("F06 second pass", () => {
  it.each([
    ["PEK T2 08:30", ["T2", "08:30"]],
    ["T3 13:05", ["T3", "13:05"]],
    ["G8 14:30", ["G8", "14:30"]],
    ["D1 09:30", ["D1", "09:30"]],
  ])("keeps a terminal or train apart from the time in %s", (text, facts) => {
    expect(factsIn(text).slice(-2)).toEqual(facts);
  });

  it("rejects a changed time after a terminal", () => {
    expect(problem("Lands PEK T2 08:30", "Llega a PEK T2 08:45", false)).toBe("protected facts changed");
  });

  it.each([
    ["time between table rows", "<table><tbody><tr><td>Bus 14:30</td></tr><tr><td>Taxi 16:00</td></tr></tbody></table>", "<table><tbody><tr><td>Bus 16:00</td></tr><tr><td>Taxi 14:30</td></tr></tbody></table>"],
    ["price between list items", "<ul><li>Tea ¥30</li><li>Duck ¥300</li></ul>", "<ul><li>Té ¥300</li><li>Pato ¥30</li></ul>"],
    ["fact between a list item and its nested list", "<ul><li>Go 14:30<ul><li>Then 16:00</li></ul></li></ul>", "<ul><li>Ve 16:00<ul><li>Luego 14:30</li></ul></li></ul>"],
  ])("rejects a swapped %s", (_, src, out) => {
    expect(problem(src, out, true)).toBe("protected facts changed");
  });

  it("still allows reordering inside one sentence and across inline tags", () => {
    expect(problem("<p>From <strong>14:30</strong> to 16:00</p>", "<p>De <strong>14:30</strong> hasta 16:00</p>", true)).toBeNull();
    expect(problem("<p>From 14:30 to 16:00</p>", "<p>Hasta 16:00 desde 14:30</p>", true)).toBeNull();
  });

  describe("month-name dates", () => {
    const es = (text: string) => {
      const p = protectSegment(text, false);
      return restoreSegment(p.wire, p, false);
    };
    it.each([
      ["Nov 15", "15 nov"],
      ["Nov 15–18", "15–18 nov"],
      ["16 Nov", "16 nov"],
      ["November 15", "15 de noviembre"],
      ["Nov 15 and 18", "15 y 18 nov"],
      ["Nov 15th", "15 nov"],
      ["Nov 15, 2026", "15 nov 2026"],
      ["November 15, 2026", "15 de noviembre de 2026"],
    ])("renders %s as %s and passes the check", (src, out) => {
      expect(es(`Salida ${src}`)).toEqual({ text: `Salida ${out}` });
      expect(problem(`Leave ${src}`, `Salida ${out}`, false)).toBeNull();
    });
    it.each([["15 nov"], ["15 nov."], ["15 de noviembre"], ["15 de Nov"]])("accepts an old cached row with %s", (out) => {
      expect(problem("Leave Nov 15", `Salida ${out}`, false)).toBeNull();
    });
    it.each([["16 nov"], ["15 dic"], ["15 y 18 nov"]])("rejects changed days: %s", (out) => {
      expect(problem("Leave Nov 15", `Salida ${out}`, false)).toBe("protected facts changed");
    });
    it("doesn't swallow the hour or a quantity", () => {
      expect(factsIn("Nov 15, 18:30")).toEqual(["Nov 15", "18:30"]);
      expect(factsIn("Nov 15 and 3 nights")).toEqual(["Nov 15"]);
    });
  });

  it.each([
    ["4-5 pm", "4-5 pm"],
    ["9-11 am", "9-11 am"],
    ["¥ 300", "¥ 300"],
    ["US$ 40", "US$ 40"],
    ["010 6512 3456", "010 6512 3456"],
    ["138 1234 5678", "138 1234 5678"],
    ["mu740", "mu740"],
    ["Sun 11/15", "11/15"],
  ])("protects %s", (text, fact) => {
    expect(factsIn(`See ${text} now`)).toEqual([fact]);
  });

  it.each([
    ["Call at 4-5 pm", "Llama a las 6-5 pm"],
    ["Fly mu740", "Vuela mu741"],
    ["Costs ¥ 300", "Cuesta ¥ 900"],
  ])("rejects a mutation of %s", (src, out) => {
    expect(problem(src, out, false)).toBe("protected facts changed");
  });

  it("protects navigation values while accepting translated labels", () => {
    const p = protectSegment("Take Line 10 to Exit 2, Gate 23, Room 1203", false);
    expect(p.wire).toBe("Take Line {{F0}} to Exit {{F1}}, Gate {{F2}}, Room {{F3}}");
    expect(problem("Take Line 10", "Toma la Línea 10", false)).toBeNull();
    expect(restoreSegment("Toma la línea {{F0}}, salida {{F1}}, puerta {{F2}}, cuarto {{F3}}", p, false)).toEqual({ text: "Toma la línea 10, salida 2, puerta 23, cuarto 1203" });
  });

  it.each([
    ["Take Line 10 to Exit 2.", "Toma la Línea 11 hasta la salida 9."],
    ["Line 10, Exit 2", "Línea 10"],
    ["Line 10", "Línea 10, salida 2"],
    ["Line 10, Exit 2", "Línea 2, salida 10"],
    ["Gate 23", "Puerta 24"],
    ["Platform 2", "Andén 3"],
    ["Room 1203", "Habitación 1204"],
    ["Terminal 2", "Terminal 3"],
    ["Exit 2A", "Salida 2B"],
    ["Exit ２Ａ", "Salida ３Ａ"],
    ["Gates 2–4", "Puertas 2–5"],
    ["Gates 2–4", "Puertas 2 y 4"],
    ["Lines 10 and 11", "Líneas 10 y 12"],
    ["Gate A12", "Andén A12"],
  ])("refuses changed, added or dropped navigation identifiers: %s", (src, out) => {
    expect(problem(src, out, false)).not.toBeNull();
  });

  it.each([
    ["Take Line 10 to Exit 2.", "Toma la Línea 10 hasta la salida 2."],
    ["LINE 10, EXIT 2", "salida 2, línea 10"],
    ["Gate A12, Room 1203", "Habitación 1203, puerta de embarque A12"],
    ["Platform 2, Terminal 3", "Andén 2, terminal 3"],
    ["Room 1203", "Cuarto 1203"],
    ["Platform 2", "Plataforma 2"],
    ["Lines 10 and 11", "Líneas 11 y 10"],
    ["Gates 2–4", "Puertas ２ a ４"],
    ["Exit ２Ａ", "Salida ２Ａ"],
    ["Stay 3 nights for 2 people", "Quédate tres noches para dos personas"],
    ["Leave at 14:30", "Salida 14:30"],
    ["Line 10, 3 pm", "Línea 10 a las 3 p. m."],
    ["Line 100, 15 Nov", "Línea 100 el 15 de nov"],
    ["Line 10 and 2 people", "Línea 10 y dos personas"],
    ["Line 10 and 2 tickets", "Línea 10 y dos boletos"],
    ["Line 10 and 2 children", "Línea 10 y dos niños"],
    ["Línea 10 y 2 pasajeros", "Line 10 and two passengers"],
    ["Line 10 and 50% off", "Línea 10 y cincuenta por ciento de descuento"],
    ["Line 10, 300 yuan", "Línea 10 por 300 yuan"],
  ])("accepts localized navigation and ordinary quantities: %s", (src, out) => {
    expect(problem(src, out, false)).toBeNull();
  });

  it.each(["2026-11-10", "2026/11/10", "２０２６-１１-１０"])("keeps ISO dates after navigation lists separate: %s", (date) => {
    const src = `Line 10, ${date}`;
    expect(factsIn(src)).toEqual(["10", date]);
    expect(protectSegment(src, false)).toEqual({ wire: "Line {{F0}}, {{F1}}", facts: ["10", date] });
    expect(problem(src, `Línea 10, ${date}`, false)).toBeNull();
    expect(sameFacts(src, "Línea 10, 2026-11-11")).toBe(false);
  });

  it("rejects changing an ISO date after a navigation range", () => {
    expect(factsIn("Lines 10–12, 2026-11-10")).toEqual(["10–12", "2026-11-10"]);
    expect(problem("Line 10, 2026-11-10", "Línea 10, 2026-11-11", false)).toBe("protected facts changed");
  });

  it("compares width variants of navigation identifiers by value", () => {
    expect(sameFacts("Exit ２Ａ", "Salida 2A")).toBe(true);
    expect(sameFacts("Exit ２Ａ", "Salida 3A")).toBe(false);
  });

  it("protects Spanish identifiers before translating back to English", () => {
    const p = protectSegment("Línea 10, salida 2, puerta A12, habitación 1203, andén 4, terminal 3", false);
    expect(p.wire).toBe("Línea {{F0}}, salida {{F1}}, puerta {{F2}}, habitación {{F3}}, andén {{F4}}, terminal {{F5}}");
    expect(p.facts).toEqual(["10", "2", "A12", "1203", "4", "3"]);
  });

  it("checks navigation identifiers through inline tags and separately in blocks", () => {
    const src = "<p>Line <strong>10</strong> to Exit 2</p>";
    expect(problem(src, "<p>Línea <strong>10</strong> hasta salida 2</p>", true)).toBeNull();
    expect(problem(src, "<p>Línea <strong>11</strong> hasta salida 9</p>", true)).toBe("protected facts changed");
    expect(problem("<p>Line 10</p><p>Line 11</p>", "<p>Línea 11</p><p>Línea 10</p>", true)).toBe("protected facts changed");
  });

  it.each([
    ["About 250 stalls open here.", "Unos doscientos cincuenta puestos abren aquí."],
    ["Fifty boats leave daily.", "50 barcos salen a diario."],
    ["Over 300 steps lead up.", "Más de trescientos escalones suben."],
  ])("accepts a count written either way: %s", (src, out) => {
    expect(problem(src, out, false)).toBeNull();
  });

  it("keeps a count after a date out of the date", () => {
    const p = protectSegment("Open since May 1, 50 boats sail.", false);
    expect(p).toEqual({ wire: "Open since {{F0}}, 50 boats sail.", facts: ["May 1"] });
    const out = "Abierto desde el 1 de mayo, con 50 barcos.";
    expect(problem("Open since May 1, 50 boats sail.", out, false)).toBeNull();
    expect(problem("Open since May 1, 50 boats sail.", out.replace("1 de", "2 de"), false)).toBe("protected facts changed");
    expect(factsIn("Nov 8, 15 and 31")).toEqual(["Nov 8, 15 and 31"]);
  });

  it.each([
    ["March 1, 20 boats sail", ["March 1"]],
    ["Mar 3 and 4 small hotels", ["Mar 3"]],
    ["marzo 1, 20 barcos", ["marzo 1"]],
    ["Nov 8, 15 and 31 at noon", ["Nov 8, 15 and 31"]],
    ["Nov 8, 15 we rest", ["Nov 8, 15"]],
    ["Nov 8–18 trip", ["Nov 8–18"]],
    ["Nov 8, 9, 2026 trip", ["Nov 8, 9, 2026"]],
    ["8, 9 and 10 November", ["8, 9 and 10 November"]],
  ])("tells a listed day from a count: %s", (text, facts) => {
    expect(factsIn(text)).toEqual(facts);
  });

  it.each([
    ["About 250 yuan.", "Unos 205 yuan."],
    ["About 250 yuan.", "Unos cuantos yuanes."],
    ["Fifty boats.", "50 boletos a ¥15."],
    ["Call +1 555 010 0199.", "Llama al +1 555 010 0198."],
  ])("still refuses a changed, dropped or added price or phone number: %s", (src, out) => {
    expect(problem(src, out, false)).toBe("protected facts changed");
  });

  it("leaves ordinary quantities unprotected", () => {
    expect(factsIn("3 nights, 45 min, 2 people")).toEqual([]);
  });

  it("rejects a lower-case mangled placeholder", () => {
    expect(restoreSegment("Sal {{f0}}", protectSegment("Leave 14:30", false), false)).toHaveProperty("why");
    expect(problem("Leave now", "Sal ya {{f0}}", false)).toBe("placeholder left over");
  });

  it("treats noscript text as fixed", () => {
    expect(problem("<noscript></noscript>", "<noscript>x</noscript>", true)).not.toBeNull();
  });
});

describe("contract gates (fail if a gate is removed)", () => {
  const seg = (text: string, html: boolean) => ({ hash: hashOf(text, SALT), text, html });

  it("publishes the rebuilt source tree, not the candidate's own markup", () => {
    const text = '<p class="x">Hello there</p>';
    const out = applyTranslations({ html: text }, SALT, new Map([[hashOf(text, SALT), "<p class='x'>Hola ya</p>"]]));
    expect(out).toEqual({ html: '<p class="x">Hola&nbsp;ya</p>' });
  });

  it("sends placeholders to the model, never the facts", async () => {
    const s = seg("Leave at 14:30 on CX367", false);
    const call = vi.fn(async () => ({ "0": "Sal a las {{F0}} en {{F1}}" }));
    const { accepted } = await translateBatch([s], call);
    expect(call).toHaveBeenCalledWith([{ wire: "Leave at {{F0}} on {{F1}}", facts: ["14:30", "CX367"] }]);
    expect(accepted.get(s.hash)).toBe("Sal a las 14:30 en CX367");
  });

  it.each([
    ["Open since May 1, 50 boats sail.", "Abierto desde el {{F0}}, zarpan 50 barcos.", "Abierto desde el 1 de mayo, zarpan 50 barcos."],
    ["From March 1, 20 boats sail.", "Desde el {{F0}}, 20 barcos zarpan.", "Desde el 1 de marzo, 20 barcos zarpan."],
    ["Closed May 1–3.", "Cerrado {{F0}}.", "Cerrado 1–3 de mayo."],
  ])("accepts an answer that keeps a date's placeholder: %s", async (text, answer, out) => {
    const s = seg(text, false);
    const { accepted, rejected } = await translateBatch([s], async () => ({ "0": answer }));
    expect(rejected).toEqual([]);
    expect(accepted.get(s.hash)).toBe(out);
  });

  it("tells the model to keep a number in words or digits, as the English has it", () => {
    expect(systemPrompt("Testland", "")).toContain("a number in words stays in words");
  });

  it("drops a batch answer that lost a placeholder", async () => {
    const s = seg("Leave at 14:30", false);
    const { accepted, rejected } = await translateBatch([s], async () => ({ "0": "Sal a las 18:30" }));
    expect(accepted.size).toBe(0);
    expect(rejected[0]).toMatch(/missing placeholder/);
  });

  it("names the fact that differs when an answer is refused for one, and takes a count written as a word", async () => {
    const refused = await translateBatch([seg("Fifty stalls open late", false)], async () => ({ "0": "50 puestos abren a las 23:00" }));
    expect(refused.rejected[0]).toMatch(/^protected facts changed \(only in the translation: "23:00"\): Fifty stalls/);
    // An amount or a contact the model made up is named by its kind, never printed.
    const made = await translateBatch([seg("Fifty stalls open late", false)], async () => ({ "0": "50 puestos, €40, a@example.com" }));
    expect(made.rejected[0]).toContain("only in the translation: an amount, number, address or code, an amount, number, address or code)");
    expect(made.rejected[0]).not.toMatch(/40|example/);
    const count = seg("Fifty stalls and about 250 seats", false);
    expect((await translateBatch([count], async () => ({ "0": "50 puestos y unos doscientos cincuenta asientos" }))).accepted.size).toBe(1);
  });

  it("stops sending a segment whose answers keep failing, until it is asked for again", async () => {
    const stuck = seg("Leave at 14:30", false);
    const fine = seg("Pack layers", false);
    const cached = seg("Bring cash", false);
    const { failed } = await translateBatch([stuck], async () => ({ "0": "Sal a las 18:30" }));
    expect(failed).toEqual([stuck.hash]);
    const done = new Map([[cached.hash, "Lleva efectivo"]]);
    const once = toTranslate([stuck, fine, cached], done, new Map([[stuck.hash, MAX_TRIES - 1]]));
    expect(once.todo).toEqual([stuck, fine]);
    const twice = toTranslate([stuck, fine, cached], done, new Map([[stuck.hash, MAX_TRIES]]));
    expect(twice.todo).toEqual([fine]);
    expect(twice.givenUp).toEqual([stuck]);
    expect(toTranslate([stuck, fine, cached], done, new Map([[stuck.hash, MAX_TRIES]]), true).todo).toEqual([stuck, fine]);
  });

  it("refuses a poisoned cache row so it gets re-translated", () => {
    const good = seg("Pack layers", false);
    const bad = seg("<p>Hello there</p>", true);
    const { done, refused } = usableCached(
      [good, bad],
      new Map([
        [good.hash, "Empaca capas"],
        [bad.hash, '<p onclick="alert(1)">Hola</p>'],
      ]),
    );
    expect([...done.keys()]).toEqual([good.hash]);
    expect(refused).toHaveLength(1);
  });

  it("refuses a poisoned override and keeps what was there", () => {
    const s = seg("Leave at 14:30", false);
    const done = new Map([[s.hash, "Sal a las 14:30"]]);
    expect(applyOverrides(done, [s], { [s.hash]: "Sal a las 18:30" })).toHaveLength(1);
    expect(done.get(s.hash)).toBe("Sal a las 14:30");
    expect(applyOverrides(done, [s], { [s.hash]: "Salimos 14:30" })).toEqual([]);
    expect(done.get(s.hash)).toBe("Salimos 14:30");
  });

  it("rejects wrong navigation identifiers in caches, overrides and fresh answers", async () => {
    const s = seg("Take Line 10 to Exit 2.", false);
    const good = "Toma la Línea 10 hasta la salida 2.";
    const wrong = "Toma la Línea 11 hasta la salida 9.";
    const cached = usableCached([s], new Map([[s.hash, wrong]]));
    expect(cached.done.size).toBe(0);
    expect(cached.refused).toHaveLength(1);
    expect(usableCached([s], new Map([[s.hash, good]])).done.get(s.hash)).toBe(good);
    const done = new Map<string, string>();
    expect(applyOverrides(done, [s], { [s.hash]: wrong })).toHaveLength(1);
    expect(done.size).toBe(0);
    expect(applyTranslations({ title: s.text }, SALT, new Map([[s.hash, wrong]]))).toEqual({ title: s.text });
    const changedKind = await translateBatch([s], async () => ({ "0": "Salida {{F0}} hasta línea {{F1}}." }));
    expect(changedKind.accepted.size).toBe(0);
    const added = await translateBatch([s], async () => ({ "0": "Línea {{F0}}, salida {{F1}}, puerta 9." }));
    expect(added.accepted.size).toBe(0);
    const fresh = await translateBatch([s], async () => ({ "0": "Toma la Línea {{F0}} hasta la salida {{F1}}." }));
    expect(fresh.accepted.get(s.hash)).toBe(good);
  });

  it("escapes a restored fact in HTML", () => {
    const src = "<p>https://x.com/?a=1&amp;lt=2</p>";
    const p = protectSegment(src, true);
    const r = restoreSegment("<p>Ver {{F0}}</p>", p, true) as { text: string };
    expect(checkTranslation(src, r.text, true)).toEqual({ text: "<p>Ver https://x.com/?a=1&amp;lt=2</p>" });
  });

  it("refuses markup added to a plain-text segment", () => {
    expect(problem("Pack layers", "<img src=x onerror=alert(1)>Empaca", false)).toBe("added markup");
  });
});

describe("a Spanish Tuesday is not March (roadmap G.6)", () => {
  it.each([
    ["5 nights, Tue 9 – Sun 14 February 2027.", "5 noches, mar 9 – dom 14 de febrero de 2027."],
    ["Tue 9 – Sun 14 February", "del martes 9 al domingo 14 de febrero"],
    ["Tuesday 9 to Sunday 14 February", "mar 9 – dom 14 de febrero"],
    ["Mon 8 – Tue 9 February", "lun 8 – mar 9 de febrero"],
    ["Mar 9 – Sun 14 April", "9 de marzo – dom 14 de abril"],
    ["Tue 9 Feb", "mar 9 feb"],
    ["Tue 9 Feb", "Mar. 9 de febrero"],
    ["Tue 9–11 Feb", "mar 9–11 de febrero"],
    ["Tue 9–11 Feb", "mar 9–11 feb"], // a lower-case month is Spanish (G.7)
    ["Tue 9, 11 and 13 Nov", "mar 9, 11 y 13 nov"],
    ["Tue 9 March", "mar 9 de marzo"],
    ["Mar 9 – 14 April", "9 de marzo – 14 de abril"],
    ["Mar  9  –  14 April", "9 de marzo – 14 de abril"],
    ["mar  9–11 feb", "mar 9–11 feb"],
    ["Tue 30 – Sun Apr 4", "mar 30 – dom 4 abr"], // the month before the last day (G.7)
    ["Tue, 30 – Sun, Apr 4", "mar, 30 – dom, 4 abr"],
    ["Tuesday 30 to Sunday April 4, 2027", "del martes 30 al domingo 4 de abril de 2027"],
  ])("%s → %s", (en, es) => {
    expect(factsDiff(en, es)).toBe("");
    expect(sameFacts(en, es)).toBe(true);
  });

  it.each([
    ["Tue 9 Feb", "mar 9 de marzo"], // the month changed
    ["Tue 9 Feb", "mar 10 de febrero"], // the day changed
    ["Tue 9 – Sun 14 February 2027", "mar 2 – dom 14 de febrero de 2027"], // the range's first day changed
    ["Tue 9 – Sun 14 February", "Hasta el dom 14 de febrero"], // or was lost
    ["Mar 9 – Sun 14 April", "Hasta el dom 14 de abril"],
    ["Tue 30 – Sun Apr 4", "mar 29 – dom 4 abr"], // the first day of a range that ends month first
    ["Tue 30 – Sun Apr 4", "Hasta el dom 4 abr"],
    ["Tue, 30 – Sun, Apr 4", "Hasta el dom 4 abr"],
    ["Tue,  30 – Sun,  Apr 4", "Hasta el dom 4 abr"],
    ["Tue 9–11 Feb", "mar 9–11 mar"], // the month changed
    ["Mar 9 – 14 April", "9–14 de abril"],
    ["Mar 9 – 14 April", "9–14 de marzo"],
    ["Tue 30  –  Sun Apr 4", "Sun Apr 4"],
    ["Mar  9  –  14 April", "9–14 de abril"],
    ["Mar 9, 14 April", "9 y 14 de abril"],
    ["Feb 9", "mar 9"], // nothing says it is a weekday
    ["Mar 9", "9 de febrero"],
    ["Mar 9 – Sun 14", "9 de febrero – dom 14"],
  ])("still refuses %s → %s", (en, es) => {
    expect(sameFacts(en, es)).toBe(false);
  });

  it.each([
    ["Mar 9", ["Mar 9"]],
    ["Mar 9–11, 2027", ["Mar 9–11, 2027"]],
    ["mar 9, 14:30", ["mar 9", "14:30"]],
    ["Mar 9 and 10", ["Mar 9 and 10"]],
    ["Mar 9, Apr 3", ["Mar 9", "Apr 3"]],
    ["Mar 9 – Apr 3", ["Mar 9", "Apr 3"]],
    ["Mar 30 – Sun Apr 4", ["Mar 30", "Apr 4"]],
    ["Mar 9 – Sun 14 April", ["Mar 9", "14 April"]],
    ["Mar 9 – 14 April", ["Mar 9", "14 April"]],
    ["Mar  9  –  14 April", ["Mar  9", "14 April"]],
    ["Mar 9, 14 April", ["Mar 9", "14 April"]],
    ["Mar 9–11, 14 April 2027", ["Mar 9–11", "14 April 2027"]],
    ["Mar 9–11 Feb", ["Mar 9", "11 Feb"]], // an English month keeps its capital
  ])("%s stays a date in March", (text, facts) => {
    expect(factsIn(text)).toEqual(facts);
  });
});
