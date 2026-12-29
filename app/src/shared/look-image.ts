/** Immutable, shared PNG artwork used by reusable looks. A theme holds an id, never an arbitrary URL or markup. */
import { z } from "zod";

export const LOOK_IMAGE_MAX_BYTES = 2 * 1024 * 1024;
export const LOOK_IMAGE_MAX_EDGE = 2048;
export const LOOK_IMAGE_ID = /^[a-f0-9]{64}$/;
export const LookImageId = z.string().regex(LOOK_IMAGE_ID, "an artwork image id is a SHA-256 hash");
export const lookImageUrl = (id: string) => `/api/portal/look-images/${id}.png`;

/** Check PNG structure, checksums and dimensions before storing it as an alpha mask. */
export function checkLookImage(bytes: Uint8Array): "too_large" | "not_png" | "wrong_size" | "not_transparent" | null {
  if (bytes.byteLength > LOOK_IMAGE_MAX_BYTES) return "too_large";
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (bytes.length < 45 || !signature.every((v, i) => bytes[i] === v)) return "not_png";
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8;
  let data = false;
  while (offset + 12 <= bytes.length) {
    const length = view.getUint32(offset);
    const end = offset + 8 + length;
    if (end + 4 > bytes.length) return "not_png";
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    let crc = 0xffffffff;
    for (let i = offset + 4; i < end; i++) {
      crc ^= bytes[i];
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    if (((crc ^ 0xffffffff) >>> 0) !== view.getUint32(end)) return "not_png";
    if (offset === 8) {
      if (type !== "IHDR" || length !== 13) return "not_png";
      const w = view.getUint32(16), h = view.getUint32(20);
      if (!w || !h || w > LOOK_IMAGE_MAX_EDGE || h > LOOK_IMAGE_MAX_EDGE) return "wrong_size";
      if (![4, 6].includes(bytes[25])) return "not_transparent";
      if (![8, 16].includes(bytes[24]) || bytes[26] !== 0 || bytes[27] !== 0 || bytes[28] > 1) return "not_png";
    } else if (type === "IHDR") return "not_png";
    if (type === "IDAT") data ||= length > 0;
    if (type === "IEND") return data && length === 0 && end + 4 === bytes.length ? null : "not_png";
    offset = end + 4;
  }
  return "not_png";
}
