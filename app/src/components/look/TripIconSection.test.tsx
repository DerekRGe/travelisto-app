// @vitest-environment jsdom
/** Roadmap 5.13: the trip's icon on the owner's Look page: the icon now, an owner's own image, and back to the seal letters. */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { centreSquare } from "@/lib/icon-image";
import { pageIcon, setPageIcon } from "@/lib/trip-theme";
import { themeVersion } from "@/shared/theme";
import { NEUTRAL_THEME } from "@/shared/theme-presets";
import { TripIconSection } from "./TripIconSection";

const net = vi.hoisted(() => ({ api: vi.fn(), images: vi.fn() }));
vi.mock("@/lib/people-api", () => ({ api: net.api, ApiError: class extends Error {} }));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/icon-image", async (orig) => ({ ...(await orig<typeof import("@/lib/icon-image")>()), iconImages: net.images }));

afterEach(() => {
  cleanup();
  net.api.mockReset();
  net.images.mockReset();
});

const V = themeVersion(NEUTRAL_THEME);

describe("TripIconSection", () => {
  it("shows the seal tile the app has now, with no way to remove what is not there", () => {
    render(<TripIconSection icon={null} theme={NEUTRAL_THEME} disabled={false} onChange={() => {}} />);
    const img = screen.getByRole("img", { name: /seal letters/ });
    expect(img.getAttribute("src")).toBe(`/icons/icon-192.png?v=${V}`);
    expect(screen.getByText("Upload an image")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Use the letters instead" })).toBeNull();
  });

  it("an owner's image: uploaded as three sizes, and it is the trip's icon at once", async () => {
    net.images.mockResolvedValue({ 512: "a", 192: "b", 180: "c" });
    net.api.mockResolvedValue({ icon: { id: "0123456789ab", source: "uploaded" } });
    const onChange = vi.fn();
    const { container } = render(<TripIconSection icon={null} theme={NEUTRAL_THEME} disabled={false} onChange={onChange} />);
    const file = new File([new Uint8Array([1, 2, 3])], "pic.jpg", { type: "image/jpeg" });
    await act(async () => {
      fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [file] } });
    });
    expect(net.api).toHaveBeenCalledWith("POST", "/api/trip/icon/upload", { images: { 512: "a", 192: "b", 180: "c" } });
    expect(onChange).toHaveBeenCalledWith({ id: "0123456789ab", source: "uploaded" });
    // The app's logo on this page follows (issue 67): the side nav shows the new picture without a reload.
    expect(pageIcon()).toBe("0123456789ab");
    setPageIcon(null);
    expect(screen.getByRole("status").textContent).toContain("Icon saved");
  });

  it("a file the browser cannot read is refused before anything is sent", async () => {
    net.images.mockRejectedValue(new Error("not an image"));
    const { container } = render(<TripIconSection icon={null} theme={NEUTRAL_THEME} disabled={false} onChange={() => {}} />);
    await act(async () => {
      fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [new File(["x"], "notes.txt")] } });
    });
    expect(net.api).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("isn't an image");
  });

  it("with an image set: shows it at its versioned address, and goes back to the letters", async () => {
    net.api.mockResolvedValue({ icon: null });
    const onChange = vi.fn();
    render(<TripIconSection icon={{ id: "0123456789ab", source: "generated" }} theme={NEUTRAL_THEME} disabled={false} onChange={onChange} />);
    expect(screen.getByRole("img", { name: "The trip's icon now" }).getAttribute("src")).toBe(`/icons/icon-192.png?v=${V}.0123456789ab`);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Use the letters instead" }));
    });
    expect(net.api).toHaveBeenCalledWith("DELETE", "/api/trip/icon");
    expect(onChange).toHaveBeenCalledWith(null);
  });

  it("offline or read-only: nothing can be changed", () => {
    const { container } = render(<TripIconSection icon={{ id: "0123456789ab", source: "generated" }} theme={NEUTRAL_THEME} disabled onChange={() => {}} />);
    expect(container.querySelector('input[type="file"]')!.hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "Use the letters instead" }).hasAttribute("disabled")).toBe(true);
  });
});

describe("centreSquare", () => {
  it("cuts the largest centred square", () => {
    expect(centreSquare(640, 480)).toEqual({ sx: 80, sy: 0, side: 480 });
    expect(centreSquare(300, 500)).toEqual({ sx: 0, sy: 100, side: 300 });
    expect(centreSquare(512, 512)).toEqual({ sx: 0, sy: 0, side: 512 });
  });
});
