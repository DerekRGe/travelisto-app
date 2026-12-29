import { describe, expect, it } from "vitest";
import { dayZoneNote } from "./day-zone";

const LISBON = "Europe/Lisbon";

describe("dayZoneNote", () => {
  it("names the day's zone for a reader whose clock is at another offset", () => {
    const note = dayZoneNote({ date: "2027-02-09", zone: LISBON, device: "America/Chicago", planZones: [LISBON] });
    expect(note).toMatchObject({ zone: LISBON, place: "Lisbon", offset: "UTC" });
    expect(note?.short).toBeTruthy();
  });

  it("says nothing for a reader on the day's own offset on a one-zone plan", () => {
    expect(dayZoneNote({ date: "2027-02-09", zone: LISBON, device: LISBON, planZones: [LISBON] })).toBeUndefined();
    // Another zone's name, the same offset on that date (London is UTC+0 in February): the same clock.
    expect(dayZoneNote({ date: "2027-02-09", zone: LISBON, device: "Europe/London", planZones: [LISBON, undefined] })).toBeUndefined();
  });

  it("compares offsets on the day itself: the same two zones agree in one month and not in another", () => {
    // Sydney and Brisbane keep the same time in July and are an hour apart in January (Sydney's summer time).
    expect(dayZoneNote({ date: "2027-07-16", zone: "Australia/Sydney", device: "Australia/Brisbane", planZones: ["Australia/Sydney"] })).toBeUndefined();
    expect(dayZoneNote({ date: "2027-01-09", zone: "Australia/Sydney", device: "Australia/Brisbane", planZones: ["Australia/Sydney"] })).toBeDefined();
  });

  it("says it on a plan with two zones, whoever reads", () => {
    expect(dayZoneNote({ date: "2027-02-09", zone: LISBON, device: LISBON, planZones: [LISBON, "Atlantic/Azores"] })).toMatchObject({ place: "Lisbon" });
    expect(dayZoneNote({ date: "2027-02-09", zone: "Atlantic/Azores", device: "Atlantic/Azores", planZones: [LISBON, "Atlantic/Azores"] })).toMatchObject({ place: "Azores", offset: "UTC-1" });
  });

  it("says nothing it cannot know: no device zone on a one-zone plan", () => {
    expect(dayZoneNote({ date: "2027-02-09", zone: LISBON, planZones: [LISBON] })).toBeUndefined();
  });
});
