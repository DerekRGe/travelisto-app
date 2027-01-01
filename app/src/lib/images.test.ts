import { describe, expect, it } from "vitest";
import type { ContentBundle } from "@/shared/schema";
import type { IndexedItem } from "./items";
import { photoUrls, stopImage } from "./images";

const OWN = "se-potluck0001";
const data = { days: [], images: { [OWN]: { file: "aaaaaaaaaaaa" }, cafe: { file: "bbbbbbbbbbbb" } } } as unknown as ContentBundle;
const cafe = { id: "cafe", kind: "restaurant", item: { id: "cafe" } } as IndexedItem;
const key = `2027-02-11~${OWN}`;

describe("the photo a stop shows", () => {
  it("is the one someone gave the stop, whatever its kind and before its place's; any other stop shows its place's", () => {
    expect(stopImage(data, { kind: "hotel" }, undefined, key)).toMatchObject({ file: "aaaaaaaaaaaa", own: true });
    expect(stopImage(data, { kind: "meal", ref: "cafe" }, cafe, key)?.file).toBe("aaaaaaaaaaaa");
    const planned = stopImage(data, { kind: "meal", ref: "cafe" }, cafe, "2027-02-11~cafe");
    expect([planned?.file, planned?.own]).toEqual(["bbbbbbbbbbbb", undefined]);
    expect(stopImage(data, { kind: "meal" }, undefined, "2027-02-11~n2")).toBeUndefined();
  });

  it("is saved for offline with the plan's", () => {
    Object.assign(globalThis, { screen: { width: 390, height: 844 } });
    expect(photoUrls(data)).toEqual(["/api/img/aaaaaaaaaaaa-t.webp", "/api/img/aaaaaaaaaaaa-m.webp"]);
  });
});
