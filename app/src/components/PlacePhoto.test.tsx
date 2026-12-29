// @vitest-environment jsdom
/** A place's photo on its sheet: the credit for everyone, "Request a new photo" for travelers and owners only (decided 2026-12-10). */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const people = vi.hoisted(() => ({ value: {} as PeopleData }));
vi.mock("@/lib/people", () => ({ usePeople: () => people.value, useOptionalPeople: () => people.value } satisfies PeopleMock));
const sent = vi.hoisted(() => ({ upload: vi.fn() }));
vi.mock("@/lib/place-photo-upload", async (original) => ({ ...(await original<typeof import("@/lib/place-photo-upload")>()), uploadPlacePhoto: sent.upload }));

import type { Photo } from "@/lib/images";
import { cancelPhotoRequestWrite, requestPhotoWrite } from "@/lib/photo-request-writes";
import { PhotoUnreadable } from "@/lib/place-photo-upload";
import { planWrite } from "@/lib/plan-writes";
import { openPhotoRequest, type PhotoRequest, photoRequestAnswer } from "@/shared/photo-requests";
import { PlacePhoto } from "./PlacePhoto";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

const FILE = "0123456789ab";
const PHOTO: Photo = { file: FILE, credit: "Photo: Example Guide", source_url: "https://guide.example.test/walk", thumb: "/t.webp", medium: "/m.webp", full: "/f.webp" };
const request = (over: Partial<PhotoRequest> = {}): PhotoRequest => ({ id: "pr-1", item_id: "lx-belem-walk", status: "open", file: FILE, reason: "Wrong place", requested_by: "u-blair", requested_by_name: "Blair", created_at: "2026-12-03T10:00:00.000Z", ...over });
const write = vi.fn();
const as = (who: "traveler" | "owner" | "follower", requests: PhotoRequest[] = [], id = "u-casey") => {
  const follower = who === "follower";
  people.value = {
    isTraveler: !follower,
    readOnly: follower,
    viewer: { id, name: "Casey", admin: who === "owner" },
    isMe: (x?: string) => x === id,
    write,
    state: follower ? null : { photo_requests: requests },
  };
};
const show = (photo: Photo | null = PHOTO, wanted = true) => render(<PlacePhoto itemId="lx-belem-walk" name="Belém riverside walk" photo={photo ?? undefined} wanted={wanted} />);
const dialog = () => within(screen.getByRole("dialog", { hidden: true }));
const openPhoto = () => fireEvent.click(screen.getByRole("button", { name: "Photo of Belém riverside walk: credit and options" }));

beforeEach(() => {
  write.mockReset().mockResolvedValue({ queued: false });
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value: function (this: HTMLDialogElement) { this.setAttribute("open", ""); } });
  Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value: function (this: HTMLDialogElement) { this.removeAttribute("open"); } });
});
afterEach(cleanup);

describe("a traveler", () => {
  it("taps the photo, sees its credit and source, and requests a new one with a short reason", () => {
    as("traveler");
    show();
    // The credit stays under the photo, as before.
    expect(screen.getAllByText("Photo: Example Guide").length).toBeGreaterThan(0);
    openPhoto();
    expect(dialog().getByRole("link", { name: "See where this photo came from" }).getAttribute("href")).toBe("https://guide.example.test/walk");
    const reason = dialog().getByLabelText("What is wrong with this one? (optional)") as HTMLInputElement;
    expect(reason.maxLength).toBe(140);
    fireEvent.change(reason, { target: { value: "  wrong   place " } });
    fireEvent.click(dialog().getByRole("button", { name: "Send request" }));
    expect(write).toHaveBeenCalledTimes(1);
    const [kind, args, opts] = write.mock.calls[0];
    expect(kind).toBe(requestPhotoWrite);
    expect(args.input).toEqual({ item_id: "lx-belem-walk", reason: "wrong place", file: FILE });
    expect(args.temp).toMatchObject({ item_id: "lx-belem-walk", status: "open", file: FILE, reason: "wrong place", requested_by: "u-casey" });
    expect(opts).toEqual({ toast: "Photo requested" });
  });

  it("sends no reason when none was typed", () => {
    as("traveler");
    show();
    openPhoto();
    fireEvent.click(dialog().getByRole("button", { name: "Send request" }));
    expect(write.mock.calls[0][1].input).toEqual({ item_id: "lx-belem-walk", file: FILE });
  });

  it("sees an open request on the photo, cannot ask again, and cancels only their own", () => {
    as("traveler", [request()]);
    show();
    expect(screen.getByText("A new photo has been requested")).toBeTruthy();
    openPhoto();
    expect(dialog().getByText(/Blair asked for this\./)).toBeTruthy();
    expect(dialog().getByText(/“Wrong place”/)).toBeTruthy();
    expect(dialog().queryByRole("button", { name: "Send request" })).toBeNull();
    expect(dialog().queryByRole("button", { name: "Cancel request" })).toBeNull();
    cleanup();

    as("traveler", [request()], "u-blair");
    show();
    openPhoto();
    expect(dialog().getByText(/You asked for this\./)).toBeTruthy();
    fireEvent.click(dialog().getByRole("button", { name: "Cancel request" }));
    expect(write).toHaveBeenCalledWith(cancelPhotoRequestWrite, { id: "pr-1" }, { toast: "Request cancelled" });
  });

  it("is told when no better photo was found, and may ask again", () => {
    as("traveler", [request({ status: "kept", closed_at: "2026-12-03T12:00:00.000Z", note: "No better photo of this place could be found." })]);
    show();
    expect(screen.queryByText("A new photo has been requested")).toBeNull();
    openPhoto();
    expect(dialog().getByRole("status").textContent).toContain("No better photo of this place could be found.");
    expect(dialog().getByRole("button", { name: "Send request" })).toBeTruthy();
  });

  it("is offered “Request a photo” where a place has none yet, and nothing where the item shows no photo", () => {
    as("traveler");
    show(null);
    fireEvent.click(screen.getByRole("button", { name: "Request a photo" }));
    fireEvent.click(dialog().getByRole("button", { name: "Send request" }));
    expect(write.mock.calls[0][1].input).toEqual({ item_id: "lx-belem-walk" });
    cleanup();
    show(null, false);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("asks about the photo it opened on, even if the sheet's photo changes while the dialog is open", () => {
    as("traveler");
    const { rerender } = show();
    openPhoto();
    fireEvent.change(dialog().getByLabelText("What is wrong with this one? (optional)"), { target: { value: "Too dark" } });
    rerender(<PlacePhoto itemId="lx-belem-walk" name="Belém riverside walk" photo={{ ...PHOTO, file: "ba9876543210" }} />);
    fireEvent.click(dialog().getByRole("button", { name: "Send request" }));
    expect(write.mock.calls[0][1].input).toEqual({ item_id: "lx-belem-walk", reason: "Too dark", file: FILE });
  });

  it("says when it opens and closes, so the sheet under it leaves its keys alone, and gives focus back to the photo", async () => {
    as("traveler");
    const onOpenChange = vi.fn();
    render(<PlacePhoto itemId="lx-belem-walk" name="Belém riverside walk" photo={PHOTO} onOpenChange={onOpenChange} />);
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
    openPhoto();
    expect(onOpenChange).toHaveBeenLastCalledWith(true);
    fireEvent.click(dialog().getByRole("button", { name: "Send request" }));
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
    await new Promise((r) => setTimeout(r, 0));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Photo of Belém riverside walk: credit and options" }));
  });

  it("names the pending request in the photo button's description", () => {
    as("traveler", [request()]);
    show();
    const button = screen.getByRole("button", { name: "Photo of Belém riverside walk: credit and options" });
    const badge = document.getElementById(button.getAttribute("aria-describedby") ?? "");
    expect(badge?.textContent).toContain("A new photo has been requested");
  });

  it("gets only the credit for a logo: it is not a photo of the place", () => {
    as("traveler");
    show({ ...PHOTO, kind: "logo", credit: "Logo: Example Line" });
    openPhoto();
    expect(dialog().queryByRole("button", { name: "Send request" })).toBeNull();
    expect(dialog().queryByText("Request a new photo")).toBeNull();
  });
});

describe("an owner", () => {
  it("cancels someone else's request", () => {
    as("owner", [request()]);
    show();
    openPhoto();
    fireEvent.click(dialog().getByRole("button", { name: "Cancel request" }));
    expect(write).toHaveBeenCalledWith(cancelPhotoRequestWrite, { id: "pr-1" }, { toast: "Request cancelled" });
  });
});

describe("a follower", () => {
  it("gets the credit and the source, and nothing to request", () => {
    as("follower", [request()]);
    show();
    expect(screen.queryByText("A new photo has been requested")).toBeNull();
    openPhoto();
    expect(dialog().getByRole("link", { name: "See where this photo came from" })).toBeTruthy();
    expect(dialog().queryByText("Request a new photo")).toBeNull();
    expect(dialog().queryByRole("textbox")).toBeNull();
    expect(dialog().queryByRole("button", { name: "Send request" })).toBeNull();
    expect(write).not.toHaveBeenCalled();
  });

  it("sees no placeholder to ask from", () => {
    as("follower");
    const { container } = show(null);
    expect(container.textContent).toBe("");
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("adding a photo you took (roadmap O.9)", () => {
  const pick = (name = "walk.jpg") => {
    const input = dialog().getByLabelText("Add your own photo") as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File([new Uint8Array([1, 2, 3])], name, { type: "image/jpeg" })] } });
  };

  it("a traveler picks one: its sizes are sent, and its record, theirs and dated, goes into the draft through the queue", async () => {
    as("traveler");
    sent.upload.mockReset().mockResolvedValue("fedcba987654");
    show();
    openPhoto();
    pick();
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(sent.upload).toHaveBeenCalledTimes(1);
    const [kind, args] = write.mock.calls[0];
    expect(kind).toBe(planWrite);
    expect(args.op).toMatchObject({ type: "put", coll: "images", key: "lx-belem-walk", row: { id: "lx-belem-walk", file: "fedcba987654", permission: "uploaded", uploaded_by: "u-casey" } });
    expect(args.op.row.checked_on).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("a photo the phone cannot read is said so, and nothing is written", async () => {
    as("traveler");
    sent.upload.mockReset().mockRejectedValue(new PhotoUnreadable("unreadable"));
    show(null);
    fireEvent.click(screen.getByRole("button", { name: "Request a photo" }));
    pick("odd.heic");
    expect(await dialog().findByRole("alert")).toHaveProperty("textContent", "This photo can't be read. Try another one.");
    expect(write).not.toHaveBeenCalled();
  });

  it("a follower is not offered it", () => {
    as("follower");
    show();
    openPhoto();
    expect(dialog().queryByLabelText("Add your own photo")).toBeNull();
  });
});

describe("the request's answer", () => {
  const kept = request({ status: "kept", closed_at: "2026-12-03T12:00:00.000Z" });
  const replaced = request({ id: "pr-2", status: "replaced", closed_at: "2026-12-04T12:00:00.000Z", new_file: "ba9876543210" });
  it("is the latest one, while it is still about the photo on screen", () => {
    expect(openPhotoRequest([kept, replaced], "lx-belem-walk")).toBeUndefined();
    expect(photoRequestAnswer([kept], "lx-belem-walk", FILE)).toBe(kept);
    expect(photoRequestAnswer([kept], "lx-belem-walk", "ffffffffffff")).toBeUndefined();
    expect(photoRequestAnswer([kept, replaced], "lx-belem-walk", "ba9876543210")).toBe(replaced);
    expect(photoRequestAnswer([kept, replaced], "lx-belem-walk", FILE)).toBeUndefined();
    expect(photoRequestAnswer([kept], "si-pena-trail", FILE)).toBeUndefined();
  });
});
