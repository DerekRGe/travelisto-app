import { describe, expect, it } from "vitest";
import type { ContentBundle } from "@/shared/schema";
import { buildPlanLinks } from "./items";

const day = (date: string, title: string, html = "") => ({ date, city: "faraway", title, status: "planned", stops: [], html, path: `itinerary/days/${date}.md` });
const bundle = (over: Partial<ContentBundle>) =>
  ({ destinations: [], hotels: [], restaurants: [], shopping: [], experiences: [], transport: [], places: [], days: [], changesets: [], ...over }) as unknown as ContentBundle;

describe("what an idea became in the plan", () => {
  it("links rows whose source is the idea", () => {
    const links = buildPlanLinks(bundle({ restaurants: [{ id: "sh-jubaoyuan", name_en: "Jubaoyuan", city: "faraway", status: "suggested", source: "bl-food1" }] as never }));
    expect(links.get("bl-food1")).toEqual([{ key: "sh-jubaoyuan", label: expect.any(String), name: "Jubaoyuan", href: expect.stringContaining("sh-jubaoyuan") }]);
  });

  it("links a day whose text names the idea", () => {
    const links = buildPlanLinks(bundle({ days: [day("2026-11-17", "Faraway Disney", "<li>Rope drop (from Blair's TikTok, bl-quze2itv)</li>")] as never }));
    expect(links.get("bl-quze2itv")?.map((l) => l.href)).toEqual(["/itinerary/2026-11-17"]);
  });

  it("links what a decided proposal changed, and only the picked option of a group decision", () => {
    const days = [day("2026-11-20", "Fly home")];
    const legs = [
      { id: "tr-fri", from_city: "faraway", to_city: "faraway", status: "suggested" },
      { id: "tr-sat", from_city: "faraway", to_city: "faraway", status: "chosen" },
    ];
    const cs = {
      id: "2026-10-07-01",
      date: "2026-10-07",
      title: "When do we fly home?",
      backlog_ids: ["bl-swap"],
      affects: ["tr-fri", "tr-sat", "/itinerary/2026-11-20"],
      html: "",
      options: [
        { id: "fri", title: "Fri", affects: ["tr-fri"] },
        { id: "sat", title: "Sat", affects: ["tr-sat"] },
      ],
    };
    const open = buildPlanLinks(bundle({ days, transport: legs, changesets: [cs] } as never));
    expect(open.get("bl-swap")).toBeUndefined();
    const decided = buildPlanLinks(bundle({ days, transport: legs, changesets: [{ ...cs, accepted_on: "2026-10-08", chosen: "sat" }] } as never));
    expect(decided.get("bl-swap")?.map((l) => l.key)).toEqual(["tr-sat", "day-2026-11-20"]);
  });

  it("lists each thing once", () => {
    const links = buildPlanLinks(
      bundle({
        restaurants: [{ id: "sh-a", name_en: "A", city: "faraway", status: "chosen", source: "bl-x" }] as never,
        changesets: [{ id: "c1", date: "2026-10-01", title: "t", backlog_ids: ["bl-x"], affects: ["sh-a"], html: "", accepted_on: "2026-10-02" }] as never,
      }),
    );
    expect(links.get("bl-x")).toHaveLength(1);
  });
});
