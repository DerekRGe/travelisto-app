// @vitest-environment jsdom
/** The airport table's lazy load: a load that failed offline is tried again when the connection comes back. */
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";

const chunk = vi.hoisted(() => ({ offline: true, loads: 0 }));
vi.mock("./airports.data.json", () => {
  chunk.loads++;
  if (chunk.offline) throw new Error("Failed to fetch dynamically imported module");
  return { default: { zones: ["Europe/Lisbon"], airports: { LIS: [38.781, -9.136, "Lisbon", 0] } } };
});

import { useAirports } from "./airports";

it("tries the table again when the connection comes back, after a load that failed offline", async () => {
  const { result } = renderHook(() => useAirports(true));
  await waitFor(() => expect(chunk.loads).toBe(1));
  expect(result.current).toBeUndefined();
  chunk.offline = false;
  await act(async () => window.dispatchEvent(new Event("online")));
  await waitFor(() => expect(result.current?.("LIS")).toMatchObject({ city: "Lisbon", zone: "Europe/Lisbon" }));
});
