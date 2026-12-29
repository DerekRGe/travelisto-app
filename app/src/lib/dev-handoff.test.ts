/** The link to the portal carries the account chosen in the preview bar there (cookies are per host); a deployed app's link is the plain address. */
import { describe, expect, it } from "vitest";
import { portalHandoff } from "./dev-tools";

const dev = { today: null, as: "blair@example.com", accounts: [] };

describe("portalHandoff", () => {
  const portal = "http://portal.localhost:5173/";

  it("is the plain address where there are no developer tools", () => {
    expect(portalHandoff(portal, "/", null)).toBe(portal);
    expect(portalHandoff(portal, "/help", null)).toBe("http://portal.localhost:5173/help");
  });

  it("goes through the portal's own adopt route with the chosen account, on to the page asked for", () => {
    const home = new URL(portalHandoff(portal, "/", dev));
    expect(home.origin).toBe("http://portal.localhost:5173");
    expect(home.pathname).toBe("/api/dev/adopt");
    expect(home.searchParams.get("email")).toBe("blair@example.com");
    expect(home.searchParams.get("to")).toBe("/");
    expect(new URL(portalHandoff(portal, "/help", dev)).searchParams.get("to")).toBe("/help");
  });

  it("is the plain address while no account is known", () => {
    expect(portalHandoff(portal, "/", { ...dev, as: null })).toBe(portal);
  });
});
