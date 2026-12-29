import { describe, expect, it } from "vitest";
import type { BookingReport } from "@/shared/api";
import type { ContentBundle } from "@/shared/schema";
import { bookedCosts, computeBudget, firmnessOf } from "./model";
import { tripSettings } from "@/shared/trip-settings";

/**
 * H4: a partial set of bookings must not replace the whole line's estimate. Each line is
 * paid-so-far (known booking costs) + the estimate for whoever isn't priced yet.
 */
const content = {
  trip: { travelers: ["Alex", "Blair", "Casey"] },
  hotels: [{ id: "h-1", status: "chosen" }],
  restaurants: [],
  experiences: [],
  transport: [
    { id: "tr-all", status: "chosen", travelers: "all", date: "2027-02-07" },
    { id: "tr-all-home", status: "chosen", travelers: "all", date: "2027-02-19" },
    { id: "tr-ej", status: "chosen", travelers: "Blair, Casey" },
    { id: "tr-ej-home", status: "chosen", travelers: "Blair, Casey" },
  ],
} as unknown as ContentBundle;

const budget = {
  rows: [
    { category: "transport", item: "Train for everyone", est_local: "3000", status: "idea", item_id: "tr-all" },
    { category: "flights", item: "Blair & Casey flight", est_local: "4000", status: "idea", item_id: "tr-ej" },
    { category: "lodging", item: "Hotel", est_local: "6000", status: "idea", item_id: "h-1" },
  ],
  summaryHtml: "",
} as unknown as ContentBundle["budget"];

let n = 0;
const rep = (over: Partial<BookingReport>): BookingReport => ({
  id: `bk-${++n}`,
  target_id: "tr-all",
  user: "Alex",
  provider: "Trip.com",
  created_at: `2026-10-0${(n % 9) + 1}T00:00:00Z`,
  ...over,
});
const run = (reports: BookingReport[], live?: Map<string, { local: number; at: string; who: string }>) =>
  computeBudget(budget, live, null, bookedCosts(content, reports));
const line = (b: ReturnType<typeof run>, id: string) => b.lines.find((l) => l.itemId === id)!;

describe("booking deposits", () => {
  it("adds a known balance once while reporting only cash paid as actual", () => {
    const report = rep({ target_id: "tr-all", travelers: "all", confirmation_ref: "DEPOSIT-1", cost: 600, currency: tripSettings().money.localCurrency, cost_local: 600, is_deposit: true, total_cost: 6000 });
    const l = line(run([report]), "tr-all");
    expect(l).toMatchObject({ paid: 600, rest: 5400, cost: 6000, actual: 600, partly: true });
    const bothLegs = { ...budget, rows: [...budget.rows, { category: "transport", item: "Return train", est_local: "3000", status: "idea", item_id: "tr-all-home" }] };
    const twice = computeBudget(bothLegs, undefined, null, bookedCosts(content, [report, { ...report, id: "bk-copy", target_id: "tr-all-home" }]));
    expect(line(twice, "tr-all")).toMatchObject({ paid: 600, rest: 5400, cost: 6000 });
    expect(line(twice, "tr-all-home")).toMatchObject({ paid: 0, rest: 0, cost: 0 });
  });

  it("keeps the estimate when the deposit's full price is unknown", () => {
    const l = line(run([rep({ target_id: "h-1", travelers: "all", cost: 600, currency: tripSettings().money.localCurrency, cost_local: 600, is_deposit: true })]), "h-1");
    expect(l).toMatchObject({ paid: 600, rest: 5400, cost: 6000, partly: true });
  });

  it("keeps both legs' estimates for a shared ticket with an unknown-total deposit", () => {
    const out = rep({ target_id: "tr-all", travelers: "all", confirmation_ref: "UNKNOWN-RETURN", cost: 600, currency: tripSettings().money.localCurrency, cost_local: 600, is_deposit: true });
    const bothLegs = { ...budget, rows: [...budget.rows, { category: "transport", item: "Return train", est_local: "3000", status: "idea", item_id: "tr-all-home" }] };
    for (const home of [
      { ...out, id: "bk-home", target_id: "tr-all-home", cost: undefined, cost_local: undefined },
      { ...out, id: "bk-home", target_id: "tr-all-home" },
    ]) {
      const b = computeBudget(bothLegs, undefined, null, bookedCosts(content, [out, home]));
      expect(line(b, "tr-all")).toMatchObject({ paid: 600, rest: 2400, cost: 3000 });
      expect(line(b, "tr-all-home")).toMatchObject({ cost: 3000, rest: 3000 });
      expect(b.actual).toBe(600);
    }
  });

  it("counts the estimate for an unknown deposit's paid share only once", () => {
    // Alex's NZ$1500 deposit stands in for his NZ$1000 share of the estimate; Blair and Casey still owe NZ$2000.
    const b = run([rep({ target_id: "tr-all", travelers: "Alex", cost: 1500, currency: tripSettings().money.localCurrency, cost_local: 1500, is_deposit: true })]);
    expect(line(b, "tr-all")).toMatchObject({ paid: 1500, rest: 2000, cost: 3500, paidEst: 1000 });
    const small = run([rep({ target_id: "tr-all", travelers: "Alex", cost: 400, currency: tripSettings().money.localCurrency, cost_local: 400, is_deposit: true })]);
    expect(line(small, "tr-all")).toMatchObject({ paid: 400, rest: 2600, cost: 3000, paidEst: 400 });
  });

  it("uses the payment's locked rate and the current planning rate for the unpaid balance", () => {
    const r = rep({ target_id: "tr-all", travelers: "all", cost: 100, currency: "AUD", cost_local: 500, is_deposit: true, total_cost: 1000 });
    const latest = { date: "2027-01-04", rate_date: "2027-01-04", rates: { AUD: 6, USD: 7, CAD: 5 }, source: "ecb" as const };
    const b = computeBudget(budget, undefined, latest, bookedCosts(content, [r], latest));
    expect(line(b, "tr-all")).toMatchObject({ paid: 500, rest: 5400, cost: 5900, actual: 500 });
  });

  it("a deposit whose total is in a currency the planning rates lack leaves its balance unknown, never NaN (Q.3, N4)", () => {
    const r = rep({ target_id: "tr-all", travelers: "all", cost: 100, currency: "AUD", cost_local: 500, is_deposit: true, total_cost: 1000 });
    const latest = { date: "2027-01-04", rate_date: "2027-01-04", rates: { USD: 7, CAD: 5 }, source: "ecb" as const };
    const booked = bookedCosts(content, [r], latest).get("tr-all");
    expect(booked?.remainingLocal).toBe(0);
    expect(booked?.hasUnknownDeposit).toBe(true);
    const b = computeBudget(budget, undefined, latest, bookedCosts(content, [r], latest));
    for (const v of [b.totalEst, b.toPay, line(b, "tr-all").cost, line(b, "tr-all").paid]) expect(Number.isFinite(v)).toBe(true);
  });
});

describe("H4: budget with partial bookings", () => {
  it("one of three travelers booked: paid + the others' share of the estimate", () => {
    const b = run([rep({ travelers: "Casey", user: "Casey", cost: 1000, currency: tripSettings().money.localCurrency, cost_local: 1000 })]);
    const l = line(b, "tr-all");
    expect(l.cost).toBe(3000);
    expect(l.paid).toBe(1000);
    expect(l.rest).toBe(2000);
    expect(l.booked).toBe(false);
    expect(l.coverage).toEqual({ covered: 1, priced: 1, of: 3 });
    expect(b.firm.booked).toBe(1000);
    // the expected total didn't fall just because Casey booked
    expect(b.targetEst).toBe(3000 + 4000 + 6000);
    expect(b.actual).toBe(1000);
  });

  it("a cheaper partial booking lowers the total only by the real difference", () => {
    const l = line(run([rep({ travelers: "Casey", cost_local: 700 })]), "tr-all");
    expect(l.cost).toBe(700 + 2000);
  });

  it("everyone booked with known costs: the line is the real total, fully booked", () => {
    const b = run([
      rep({ travelers: "Alex", cost_local: 900 }),
      rep({ travelers: "Blair, Casey", cost_local: 1800 }),
    ]);
    const l = line(b, "tr-all");
    expect(l).toMatchObject({ cost: 2700, paid: 2700, rest: 0, source: "actual", booked: true, status: "booked" });
    expect(firmnessOf(l)).toBe("booked");
  });

  it("an unknown cost keeps the estimate for the travelers it covers; a zero cost is a real zero", () => {
    const b = run([
      rep({ travelers: "Casey", cost_local: 1000 }),
      rep({ travelers: "Blair" }), // booked, cost not reported
    ]);
    const l = line(b, "tr-all");
    expect(l.coverage).toEqual({ covered: 2, priced: 1, of: 3 });
    expect(l.cost).toBe(1000 + 2000);
    expect(l.booked).toBe(false);

    const z = line(run([rep({ cost: 0, currency: tripSettings().money.localCurrency, cost_local: 0 })]), "tr-all");
    expect(z).toMatchObject({ cost: 0, paid: 0, source: "actual", booked: true });
  });

  it("a fully covered booking with no cost keeps the quote and shows as booked", () => {
    const live = new Map([["h-1", { local: 5500, at: "2026-12-24T00:00:00Z", who: "Blair" }]]);
    const l = line(run([rep({ target_id: "h-1" })], live), "h-1");
    expect(l).toMatchObject({ cost: 5500, source: "quote", booked: true, status: "booked", paid: undefined });
  });

  it("splits a leg for some travelers by those travelers only", () => {
    const l = line(run([rep({ target_id: "tr-ej", travelers: "Blair", cost_local: 2100 })]), "tr-ej");
    expect(l.coverage).toEqual({ covered: 1, priced: 1, of: 2 });
    expect(l.cost).toBe(2100 + 2000);
  });

  it("a hotel booking marked for everyone is the whole line", () => {
    const l = line(run([rep({ target_id: "h-1", travelers: "all", cost_local: 6200 })]), "h-1");
    expect(l).toMatchObject({ cost: 6200, source: "actual", booked: true });
  });

  it("ignores reports with neither provider nor confirmation number", () => {
    const l = line(run([rep({ provider: " ", cost_local: 50 })]), "tr-all");
    expect(l).toMatchObject({ cost: 3000, source: "estimate", booked: false });
    expect(l.paid).toBeUndefined();
  });
});

describe("F08: a cancelled booking keeps its payment", () => {
  it("still counts as paid, without covering anyone, until a refund comes back", () => {
    const l = line(run([rep({ cost_local: 2900, status: "cancelled" }), rep({ travelers: "Casey", cost_local: 1000, status: "superseded" })]), "tr-all");
    expect(l).toMatchObject({ paid: 3900, cost: 6900, rest: 3000, source: "estimate", booked: false });
    expect(l.coverage).toMatchObject({ covered: 0, priced: 0 });
  });
});

describe("review fixes: return tickets, duplicates, hotels", () => {
  const b2 = {
    rows: [
      { category: "transport", item: "Train for everyone", est_local: "3000", status: "idea", item_id: "tr-all" },
      { category: "flights", item: "Out", est_local: "4000", status: "idea", item_id: "tr-ej" },
      { category: "flights", item: "Home", est_local: "4000", status: "idea", item_id: "tr-ej-home" },
      { category: "lodging", item: "Hotel", est_local: "6000", status: "idea", item_id: "h-1" },
    ],
    summaryHtml: "",
  } as unknown as ContentBundle["budget"];
  const run2 = (reports: BookingReport[]) => computeBudget(b2, undefined, null, bookedCosts(content, reports));
  const at = (d: number) => `2026-10-${String(d).padStart(2, "0")}T00:00:00Z`;

  it("a return leg on a ticket whose cost sits on the flight out counts as paid", () => {
    const b = run2([
      rep({ target_id: "tr-ej", provider: "Amex Travel", confirmation_ref: "EV3", travelers: "Casey", cost_local: 2500, created_at: at(1) }),
      rep({ target_id: "tr-ej-home", provider: "Amex Travel", confirmation_ref: "ev3", travelers: "Casey", created_at: at(1) }),
    ]);
    expect(line(b, "tr-ej").cost).toBe(2500 + 2000);
    const home = line(b, "tr-ej-home");
    expect(home.coverage).toEqual({ covered: 1, priced: 1, of: 2 });
    expect(home.cost).toBe(0 + 2000);
    // Without the costed ticket elsewhere, the cost stays unknown.
    expect(line(run2([rep({ target_id: "tr-ej-home", confirmation_ref: "ZZZ", travelers: "Casey" })]), "tr-ej-home").cost).toBe(4000);
  });

  it("the same ticket reported twice isn't added up, whichever came first", () => {
    const whole = { confirmation_ref: "R1", cost_local: 3000 };
    const seat = { confirmation_ref: "R1", travelers: "Casey", cost_local: 1000 };
    expect(line(run2([rep({ ...whole, created_at: at(1) }), rep({ ...seat, created_at: at(2) })]), "tr-all")).toMatchObject({ cost: 3000, paid: 3000 });
    expect(line(run2([rep({ ...seat, created_at: at(1) }), rep({ ...whole, created_at: at(2) })]), "tr-all")).toMatchObject({ cost: 3000, paid: 3000 });
    // One ref, each person paying their own seat: those add up.
    const l = line(run2([rep({ target_id: "tr-ej", confirmation_ref: "R2", travelers: "Blair", cost_local: 1900 }), rep({ target_id: "tr-ej", confirmation_ref: "R2", travelers: "Casey", cost_local: 2100 })]), "tr-ej");
    expect(l).toMatchObject({ cost: 4000, paid: 4000, source: "actual" });
  });

  it("ignores the cost of a booking for nobody on the item", () => {
    const l = line(run2([rep({ target_id: "tr-ej", travelers: "Alex", cost_local: 500 })]), "tr-ej");
    expect(l.cost).toBe(4000);
    expect(l.paid).toBeUndefined();
    expect(l.coverage).toMatchObject({ covered: 0, priced: 0 });
  });

  it("one of two hotel rooms booked doesn't replace the hotel's estimate", () => {
    // Who it covers not given: what was paid offsets the estimate but never lowers the line.
    const one = line(run2([rep({ target_id: "h-1", cost_local: 3000 })]), "h-1");
    expect(one).toMatchObject({ cost: 6000, paid: 3000, partly: true, unspecified: true });
    const both = line(run2([rep({ target_id: "h-1", confirmation_ref: "A", cost_local: 3000 }), rep({ target_id: "h-1", confirmation_ref: "B", cost_local: 3300 })]), "h-1");
    expect(both).toMatchObject({ cost: 6300, paid: 6300 });
    // Named rooms use coverage like a leg.
    const named = line(run2([rep({ target_id: "h-1", travelers: "Alex", cost_local: 2000 })]), "h-1");
    expect(named).toMatchObject({ cost: 2000 + 4000, partly: true });
    expect(named.coverage).toEqual({ covered: 1, priced: 1, of: 3 });
  });

  it("actualEst is the estimate for the paid share only", () => {
    expect(run2([rep({ travelers: "Casey", cost_local: 1000 })]).actualEst).toBe(1000);
  });
});

describe("invariant: never below what's known, no payment counted twice", () => {
  const b3 = {
    rows: [
      { category: "flights", item: "Out", est_local: "3000", status: "idea", item_id: "tr-all" },
      { category: "flights", item: "Home", est_local: "3000", status: "idea", item_id: "tr-all-home" },
    ],
    summaryHtml: "",
  } as unknown as ContentBundle["budget"];
  type R = Partial<BookingReport>;
  const ABC = { provider: "Cathay", confirmation_ref: "ABC" };
  const wideFree: R = { ...ABC, travelers: "all" };
  const wide = (c: number, leg = "tr-all"): R => ({ ...ABC, target_id: leg, travelers: "all", cost_local: c });
  const seat = (who: string, c?: number, leg = "tr-all"): R => ({ ...ABC, target_id: leg, travelers: who, ...(c === undefined ? {} : { cost_local: c }) });
  const home = (r: R): R => ({ ...r, target_id: "tr-all-home" });
  const deposit = (who: string, c: number): R => ({ ...seat(who, c), cost: c, currency: tripSettings().money.localCurrency, is_deposit: true });

  // [name, reports, expected Out, expected Home]
  const cases: [string, R[], number, number][] = [
    ["wide no-cost + Alex's costed seat", [wideFree, seat("Alex", 1000)], 1000 + 2000, 3000],
    ["wide costed + a re-reported seat", [wide(2700), seat("Alex", 1000)], 2700, 3000],
    ["three seats on one ref", [seat("Alex", 900), seat("Blair", 900), seat("Casey", 900)], 2700, 3000],
    ["Alex's seat out, wide no-cost home", [seat("Alex", 1000), home(wideFree)], 1000 + 2000, 0 + 2000],
    ["wide costed out, wide no-cost home", [wide(2700), home(wideFree)], 2700, 0],
    ["full cost on both legs", [wide(2700), wide(2700, "tr-all-home")], 2700, 0],
    ["wide no-cost both legs", [wideFree, home(wideFree)], 3000, 3000],
    ["Alex costed home only, wide no-cost out", [wideFree, seat("Alex", 1000, "tr-all-home")], 0 + 2000, 1000 + 2000],
    // A deposit with no known total offsets only the share of the travelers it covers.
    ["Alex's NZ$1500 deposit, total unknown", [deposit("Alex", 1500)], 1500 + 2000, 3000],
    ["Alex's NZ$500 deposit, total unknown", [deposit("Alex", 500)], 500 + 500 + 2000, 3000],
    ["Alex's NZ$1500 deposit + Blair's NZ$900 seat", [deposit("Alex", 1500), seat("Blair", 900)], 1500 + 900 + 1000, 3000],
    ["Alex's deposits on two tickets, totals unknown", [deposit("Alex", 800), { ...deposit("Alex", 700), confirmation_ref: "XYZ" }], 800 + 700 + 2000, 3000],
    ["wide NZ$600 deposit, total unknown", [{ ...wide(600), is_deposit: true }], 600 + 2400, 3000],
  ];
  const days = (rs: R[]) => rs.map((r, i) => rep({ ...r, created_at: `2026-10-${String(10 + i).padStart(2, "0")}T00:00:00Z` }));
  for (const [name, reports, out, back] of cases) {
    for (const [order, list] of [["in order", reports], ["reversed", [...reports].reverse()]] as const) {
      it(`${name} (${order})`, () => {
        const b = computeBudget(b3, undefined, null, bookedCosts(content, days(list)));
        expect(line(b, "tr-all").cost).toBe(out);
        expect(line(b, "tr-all-home").cost).toBe(back);
        // Never below the distinct payments known (same ticket, same amount and people = one payment).
        const distinct = new Set(list.filter((r) => r.cost_local != null).map((r) => `${r.travelers}|${r.cost_local}`));
        const known = [...distinct].reduce((a, k) => a + Number(k.split("|")[1]), 0);
        expect(b.targetEst).toBeGreaterThanOrEqual(known);
        expect(b.firm.booked).toBeLessThanOrEqual(known);
      });
    }
  }
});

describe("pay later: booked at a known price, not paid yet", () => {
  const later = (over: Partial<BookingReport> = {}) => rep({ target_id: "h-1", travelers: "all", confirmation_ref: "LATER-1", cost: 0, cost_local: 0, currency: tripSettings().money.localCurrency, is_deposit: true, total_cost: 790, ...over });
  it("counts the expected total in the line, firm, but never as paid", () => {
    const b = run([later()]);
    const l = line(b, "h-1");
    expect(l).toMatchObject({ cost: 790, rest: 790, toPay: 790, balanceKind: "payLater", booked: true, source: "actual" });
    expect(l.paid).toBeUndefined();
    expect(l.actual).toBeUndefined();
    expect(firmnessOf(l)).toBe("booked");
    expect(b.actual).toBe(0);
    expect(b.toPay).toBe(790);
    expect(b.toPayCount).toBe(1);
  });
  it("once paid (a different amount than expected), it's paid and nothing is left", () => {
    const l = line(run([later({ cost: 812.4, cost_local: 812.4, is_deposit: false, total_cost: null })]), "h-1");
    expect(l).toMatchObject({ cost: 812.4, paid: 812.4, actual: 812.4, rest: 0 });
    expect(l.toPay).toBeUndefined();
  });
  it("a deposit's balance paid as its own payment leaves nothing to pay", () => {
    const l = line(run([later({ cost: 200, cost_local: 200 }), rep({ target_id: "h-1", travelers: "all", confirmation_ref: "LATER-1", cost: 560, cost_local: 560, currency: tripSettings().money.localCurrency })]), "h-1");
    expect(l).toMatchObject({ paid: 760, rest: 0, cost: 760 });
  });
  it("NZ$0 on points is still a real zero with nothing to pay", () => {
    const l = line(run([rep({ target_id: "h-1", travelers: "all", cost: 0, cost_local: 0, currency: tripSettings().money.localCurrency })]), "h-1");
    expect(l).toMatchObject({ cost: 0, paid: 0, actual: 0 });
    expect(l.toPay).toBeUndefined();
  });
});

