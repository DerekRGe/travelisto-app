import { describe, expect, it } from "vitest";
import { actionsFor, changeStatus } from "./plan-status";

const ITEM = ["suggested", "shortlisted", "chosen", "booked", "confirmed", "rejected"];
const PREP = ["active", "rejected"];
const row = { id: "ht-cafe", status: "suggested", name_en: "Cafe", reason: "" };

describe("what a row with a status offers", () => {
  it("an idea can be chosen, shortlisted or rejected, but not what it already is", () => {
    expect(actionsFor("suggested", ITEM)).toEqual(["choose", "shortlist", "reject"]);
    expect(actionsFor("shortlisted", ITEM)).toEqual(["choose", "reject"]);
    expect(actionsFor("chosen", ITEM)).toEqual(["shortlist", "reject"]);
  });

  it("a rejected row can only come back, and is never offered a delete", () => {
    expect(actionsFor("rejected", ITEM)).toEqual(["choose", "shortlist", "restore"]);
    expect(actionsFor("rejected", PREP)).toEqual(["restore"]);
    expect(actionsFor("active", PREP)).toEqual(["reject"]);
  });

  it("a booked row is not moved back to chosen or to the shortlist", () => {
    expect(actionsFor("booked", ITEM)).toEqual(["reject"]);
    expect(actionsFor("confirmed", ITEM)).toEqual(["reject"]);
  });
});

describe("changing the status", () => {
  it("rejecting needs a reason, and says why and when", () => {
    expect(changeStatus(row, "reject", "2027-01-25", "   ")).toEqual({ ok: false, problem: "reason" });
    const r = changeStatus(row, "reject", "2027-01-25", " too far from the harbour ");
    expect(r).toEqual({ ok: true, row: { ...row, status: "rejected", reason: "too far from the harbour", decided_on: "2027-01-25" } });
  });

  it("choosing records the day, shortlisting does not", () => {
    expect(changeStatus(row, "choose", "2027-01-25")).toMatchObject({ ok: true, row: { status: "chosen", decided_on: "2027-01-25" } });
    const s = changeStatus(row, "shortlist", "2027-01-25");
    expect(s).toMatchObject({ ok: true, row: { status: "shortlisted" } });
    expect(s.ok && "decided_on" in s.row).toBe(false);
  });

  it("restoring keeps the reason it was rejected for, and a prepare task goes back to active", () => {
    const gone = { ...row, status: "rejected", reason: "closed down", decided_on: "2026-12-25" };
    expect(changeStatus(gone, "restore", "2027-01-25", "", ITEM)).toMatchObject({ ok: true, row: { status: "suggested", reason: "closed down" } });
    expect(changeStatus(gone, "restore", "2027-01-25", "", PREP)).toMatchObject({ ok: true, row: { status: "active" } });
  });

  it("does not change the row it was given", () => {
    const before = JSON.stringify(row);
    changeStatus(row, "reject", "2027-01-25", "no");
    expect(JSON.stringify(row)).toBe(before);
  });
});
