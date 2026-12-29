import { describe, expect, it } from "vitest";
import { detectType, IDEA_TITLE_MAX, ideaText } from "./meta";

describe("detectType", () => {
  it("keeps the old guesses", () => {
    expect(detectType("https://www.tiktok.com/@x/video/1234567890")).toBe("tiktok");
    expect(detectType("https://www.example.co.example/dining/menu")).toBe("restaurant");
    expect(detectType("https://www.booking.com/hotel/tl/x.html")).toBe("hotel");
    expect(detectType("https://www.trip.com/travel-guide/attraction/x")).toBe("experience");
    expect(detectType("https://example.org/page")).toBeNull();
  });
  it("calls Instagram and YouTube links a neutral link", () => {
    for (const u of ["https://www.instagram.com/reel/Cx/", "instagram.com/p/abc", "https://youtu.be/abc", "https://www.youtube.com/watch?v=1"]) expect(detectType(u), u).toBe("link");
  });
});

import { ideaOutcome } from "./YourIdeas";
describe("ideaOutcome", () => {
  it("is open, in the plan, or not this time", () => {
    expect(["new", "triaging", "question", "needs-local", "needs-alex", "in-changeset"].map((s) => ideaOutcome(s as never))).toEqual(Array(6).fill("open"));
    expect(ideaOutcome("done")).toBe("plan");
    expect(ideaOutcome("accepted")).toBe("plan");
    expect(ideaOutcome("declined")).toBe("no");
  });
});

describe("ideaText", () => {
  it("short text is the title alone", () => {
    expect(ideaText("Dinner by the river")).toEqual({ title: "Dinner by the river" });
    expect(ideaText("x".repeat(IDEA_TITLE_MAX))).toEqual({ title: "x".repeat(IDEA_TITLE_MAX) });
  });

  it("long text keeps every word in the body, under its first line", () => {
    const typed = `Flights for the way in\n${"AB123 ".repeat(60)}`.trim();
    expect(ideaText(typed)).toEqual({ title: "Flights for the way in", body: typed });
  });

  it("a long first line is cut for the title only, and marked as cut", () => {
    const typed = "word ".repeat(80).trim();
    const { title, body } = ideaText(typed);
    expect(body).toBe(typed);
    expect(title.length).toBeLessThanOrEqual(IDEA_TITLE_MAX);
    expect(title.endsWith("…")).toBe(true);
  });
});
