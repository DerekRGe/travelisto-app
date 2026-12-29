/**
 * A place's photo a traveler or owner adds from its sheet (roadmap O.9): made into the three sizes every plan photo has, on the phone,
 * and sent to the trip's storage (worker/place-photos.ts). Drawing it again on a canvas leaves the camera's metadata (where it was taken,
 * the device) behind. Its record then goes into the draft through the write queue (`uploadedPhotoRow`, PlacePhoto.tsx).
 *
 *   const file = await uploadPlacePhoto(picked);   // "a1b2c3d4e5f6", the name the three sizes are stored under
 *
 * Sizes, as scripts/images.ts makes them: a 320 px square from the middle (`-t`), at most 800 px (`-m`) and at most 1280 px (`-f`).
 * WebP where the browser can make it; JPEG where it cannot (Safari), which the Worker stores and serves as such.
 */
import type { ImageRow } from "@/shared/schema";
import { request } from "./people-api";

/** A photo a phone cannot read, or one too big to send even after it is made smaller. */
export class PhotoUnreadable extends Error {}

const SIZES = { t: { edge: 320, square: true, quality: 0.72 }, m: { edge: 800, square: false, quality: 0.74 }, f: { edge: 1280, square: false, quality: 0.78 } } as const;
type Size = keyof typeof SIZES;

/** The largest a size may be (the Worker's limit). */
const MAX_BYTES = 2 * 1024 * 1024;

function encode(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((done, fail) =>
    canvas.toBlob(
      (webp) => {
        if (webp && webp.type === "image/webp") return done(webp);
        // This browser cannot make WebP: a JPEG instead.
        canvas.toBlob((jpeg) => (jpeg ? done(jpeg) : fail(new PhotoUnreadable("could not encode"))), "image/jpeg", quality + 0.08);
      },
      "image/webp",
      quality,
    ),
  );
}

async function sized(bitmap: ImageBitmap, size: Size): Promise<Blob> {
  const { edge, square, quality } = SIZES[size];
  const canvas = document.createElement("canvas");
  const { width: w, height: h } = bitmap;
  if (square) {
    const side = Math.min(w, h);
    canvas.width = canvas.height = Math.min(edge, side);
    canvas.getContext("2d")!.drawImage(bitmap, (w - side) / 2, (h - side) / 2, side, side, 0, 0, canvas.width, canvas.height);
  } else {
    const scale = Math.min(1, edge / Math.max(w, h));
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  }
  const blob = await encode(canvas, quality);
  if (blob.size > MAX_BYTES) throw new PhotoUnreadable("too large");
  return blob;
}

/** The three sizes of a picked photo. */
export async function photoSizes(file: Blob): Promise<Record<Size, Blob>> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new PhotoUnreadable("unreadable");
  }
  try {
    return { t: await sized(bitmap, "t"), m: await sized(bitmap, "m"), f: await sized(bitmap, "f") };
  } finally {
    bitmap.close();
  }
}

/** The name a photo is stored under: the first 12 hex of its full size's SHA-256 (the Worker checks it). */
export async function photoName(full: Blob): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", await full.arrayBuffer()));
  return [...digest.slice(0, 6)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Make the sizes and send them; resolves with the photo's name. Needs a connection: nothing is kept on the phone. */
export async function uploadPlacePhoto(file: Blob): Promise<string> {
  const sizes = await photoSizes(file);
  const name = await photoName(sizes.f);
  for (const s of ["f", "m", "t"] as const) await request("PUT", `/api/place-photos/${name}-${s}.webp`, { raw: sizes[s], headers: { "content-type": sizes[s].type }, timeoutMs: 60_000 });
  return name;
}

/** The record of a photo someone uploaded, as the draft's images table holds it: theirs, and the day (`today`, ISO). */
export const uploadedPhotoRow = (itemId: string, file: string, by: string, today: string): Record<string, string> & Pick<ImageRow, "id"> => ({
  id: itemId,
  file,
  permission: "uploaded",
  uploaded_by: by,
  checked_on: today,
  modifications: "Resized and re-encoded on the phone",
});
