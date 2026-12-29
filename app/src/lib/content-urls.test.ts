// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { contentAudience, contentUrls, identityKey } from "./content-urls";

beforeEach(() => localStorage.clear());
const remember = (role: string) => localStorage.setItem(identityKey(), JSON.stringify({ me: { email: "a@b", role } }));

describe("contentUrls", () => {
  it("a family account asks for the family file, by language", () => {
    remember("family");
    expect(contentAudience()).toBe("family");
    expect(contentUrls("en").content).toBe("/content/family.json");
    expect(contentUrls("es-MX").content).toBe("/content/es-MX/family.json");
  });

  it("a traveler asks for the traveler file; before the role is known, the same URL but unconfirmed", () => {
    expect(contentAudience()).toBe("unknown");
    remember("traveler");
    expect(contentAudience()).toBe("traveler");
    expect(contentUrls("en").content).toBe("/content/content.json");
  });

  it("View as family reads the family file without changing who is remembered", () => {
    remember("traveler");
    localStorage.setItem("fx27:view-as-family", "1");
    expect(contentAudience()).toBe("family");
    expect(contentUrls("en").content).toBe("/content/family.json");
  });
});
