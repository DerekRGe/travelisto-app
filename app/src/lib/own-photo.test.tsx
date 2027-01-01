// @vitest-environment jsdom
/** A stop's own photo goes after the stop, and only where the stop was taken. */
import { renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { en } from "@/i18n/en";
import type { PeopleMock } from "@/test/typed-mocks";

const m = vi.hoisted(() => ({ write: vi.fn(), upload: vi.fn(), success: vi.fn(), error: vi.fn() }));
vi.mock("./people", () => ({ usePeople: () => ({ viewer: { id: "u-a", name: "Alex" }, write: m.write }) }) as unknown as PeopleMock);
vi.mock("./place-photo-upload", async (orig) => ({ ...(await orig<typeof import("./place-photo-upload")>()), uploadPlacePhoto: m.upload }));
vi.mock("./toast", () => ({ toast: { success: m.success, error: m.error } }));
const { useStopPhoto } = await import("./own-photo");

const photo = new File(["x"], "a.jpg");
const send = (saved?: Promise<boolean>) => renderHook(() => useStopPhoto()).result.current({ id: "se-potluck0001" }, photo, saved);
beforeEach(() => {
  for (const f of Object.values(m)) f.mockReset();
  m.upload.mockResolvedValue("aaaaaaaaaaaa");
  m.write.mockResolvedValue({ queued: false });
});

it("a refused stop gets no photo", async () => {
  await send(Promise.resolve(false));
  expect(m.upload).not.toHaveBeenCalled();
  expect(m.write).not.toHaveBeenCalled();
});

it("a stored stop's photo is recorded under the stop's id; one whose record waits on the phone says that", async () => {
  await send(Promise.resolve(true));
  expect(m.write.mock.calls[0][1]).toMatchObject({ op: { coll: "images", key: "se-potluck0001", row: { file: "aaaaaaaaaaaa", uploaded_by: "u-a" } } });
  expect(m.success).toHaveBeenLastCalledWith(en.common.photoRequest.uploaded);
  m.write.mockResolvedValue({ queued: true });
  await send();
  expect(m.success).toHaveBeenLastCalledWith(en.people.queuedWrite);
});

it("a photo that cannot be sent says the stop is saved", async () => {
  m.upload.mockRejectedValue(new Error("offline"));
  await send(Promise.resolve(true));
  expect(m.error).toHaveBeenCalledWith(en.itinerary.edits.photoFailed);
});
