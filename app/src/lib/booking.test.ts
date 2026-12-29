import { afterEach, describe, expect, it } from "vitest";
import { prefilledHotelUrl, party } from "./booking";
import { setRoster } from "./roster";

const stay = { checkIn: "2027-02-12", checkOut: "2027-02-13" };

describe("the party in a booking link", () => {
  afterEach(() => setRoster([]));
  it("follows the roster as it changes after import", () => {
    const url = "https://www.booking.com/hotel/xx/some-hotel.html";
    setRoster([]);
    expect(new URL(prefilledHotelUrl(url, stay)!).searchParams.get("group_adults")).toBe("1");
    setRoster([{ id: "a", name: "A" }, { id: "b", name: "B" }, { id: "c", name: "C" }]);
    expect(party().adults).toBe(3);
    expect(new URL(prefilledHotelUrl(url, stay)!).searchParams.get("group_adults")).toBe("3");
    const trip = new URL(prefilledHotelUrl("https://www.trip.com/hotels/x-hotel-detail-123/", stay)!);
    expect(trip.searchParams.get("adult")).toBe("3");
  });
});
