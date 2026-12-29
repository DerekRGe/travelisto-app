// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

const setItemOwner = vi.fn(async () => {});
let owners: NonNullable<PeopleData["itemOwners"]> = new Map();
let traveler = true;
vi.mock("@/lib/people", async (orig) => ({
  ...(await orig<typeof import("@/lib/people")>()),
  usePeople: () => ({ isTraveler: traveler, readOnly: false, me: { name: "Blair" }, isMe: (_id?: string, name?: string) => name === "Blair", travelers: ["Alex", "Blair", "Casey"], itemOwners: owners, setItemOwner } satisfies PeopleData),
} satisfies PeopleMock));
const { OwnerControl } = await import("./OwnerControl");

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  owners = new Map();
  traveler = true;
});

describe("who is booking this", () => {
  it("one tap claims an unowned item", () => {
    render(<OwnerControl id="r1" title="House of Lamb" />);
    fireEvent.click(screen.getByRole("button", { name: "I'll book this" }));
    expect(setItemOwner).toHaveBeenCalledWith("r1", "Blair", { toast: "You're booking House of Lamb" });
  });

  it("the owner's avatar hands it over or releases it", async () => {
    owners = new Map([["r1", { owner: "Blair" }]]);
    render(<OwnerControl id="r1" title="House of Lamb" />);
    fireEvent.click(screen.getByRole("button", { name: "Blair is booking this. Change" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Hand to Casey" }));
    expect(setItemOwner).toHaveBeenLastCalledWith("r1", "Casey", expect.anything());
    fireEvent.click(screen.getByRole("button", { name: "Blair is booking this. Change" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Nobody yet" }));
    expect(setItemOwner).toHaveBeenLastCalledWith("r1", null, expect.anything());
  });

  it("family never see it", () => {
    traveler = false;
    const { container } = render(<OwnerControl id="r1" title="x" />);
    expect(container).toBeEmptyDOMElement();
  });
});
