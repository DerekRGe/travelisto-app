/**
 * An owner's own picture as a trip icon (roadmap 5.13), made in the browser: the Worker cannot resize images, so the page cuts the
 * picture to a square from its centre and draws the three PNGs a trip icon is (512, 192 and 180 px), base64 for the upload
 * (POST /api/trip/icon/upload, worker/trip-icon.ts, which checks each one again).
 */
import { ICON_SIZES, type IconSize } from "@/shared/trip-icon";

/** The centre square of a picture `w` by `h`: where to cut it from. */
export function centreSquare(w: number, h: number): { sx: number; sy: number; side: number } {
  const side = Math.min(w, h);
  return { sx: Math.floor((w - side) / 2), sy: Math.floor((h - side) / 2), side };
}

const toBase64 = (buf: ArrayBuffer) => {
  const bytes = new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
};

/** The three PNGs of a picture the browser can read; throws when it cannot read it as an image. */
export async function iconImages(file: Blob): Promise<Record<IconSize, string>> {
  const bitmap = await createImageBitmap(file);
  try {
    const { sx, sy, side } = centreSquare(bitmap.width, bitmap.height);
    const out = {} as Record<IconSize, string>;
    for (const size of ICON_SIZES) {
      const canvas = document.createElement("canvas");
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("no 2d canvas");
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(bitmap, sx, sy, side, side, 0, 0, size, size);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!blob) throw new Error("the canvas made no PNG");
      out[size] = toBase64(await blob.arrayBuffer());
    }
    return out;
  } finally {
    bitmap.close();
  }
}
