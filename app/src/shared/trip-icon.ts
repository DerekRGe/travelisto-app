/**
 * A trip's own icon (roadmap 5.13): an image made by an image model in the routine, or uploaded by the trip's owner, that replaces the
 * seal tile once the owner chooses it. Shared by the Worker (worker/trip-icon.ts), the app (the owner's card and the Look page) and the
 * routine's tool (scripts/icon.ts).
 *
 * An icon is three square PNGs, 512, 192 and 180 pixels (the home-screen and maskable icon, the small icon and favicon, and the iPhone's
 * home-screen icon). The Worker cannot resize images, so whoever stores an icon sends all three; the Worker checks each is a real PNG of
 * exactly its size (`checkIconPng`) before anything is written.
 */
import { z } from "zod";

export const ICON_SIZES = [512, 192, 180] as const;
export type IconSize = (typeof ICON_SIZES)[number];

/** An icon's id: 12 random hex digits, the folder its images are stored under (icon/<id>/). */
export const ICON_ID = /^[a-f0-9]{12}$/;
export const IconId = z.string().regex(ICON_ID, "an icon's id is 12 hex digits");

/** The most each size may weigh. A flat icon is far smaller; the cap stops a photo or a padded file. */
export const ICON_MAX_BYTES: Record<IconSize, number> = { 512: 1024 * 1024, 192: 256 * 1024, 180: 256 * 1024 };

/** Who made a stored icon: the routine's image model, or the owner's own upload. */
export const ICON_SOURCES = ["generated", "uploaded"] as const;
export type IconSource = (typeof ICON_SOURCES)[number];

/** The trip's pointer to its icon (`trips.icon`): which stored image, where it came from, when and by whom (an account id). */
export const TripIconSchema = z
  .object({ id: IconId, source: z.enum(ICON_SOURCES), at: z.string().min(1).max(40), by: z.string().max(100).nullable() })
  .strict();
export type TripIcon = z.infer<typeof TripIconSchema>;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** A PNG's width and height from its header (the signature, then the IHDR chunk first), or null when it is not a PNG. */
export function pngDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.byteLength < 33) return null;
  for (let i = 0; i < PNG_SIGNATURE.length; i++) if (bytes[i] !== PNG_SIGNATURE[i]) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // The first chunk is IHDR, 13 bytes long: width, height (big-endian), then depth, colour type and the rest.
  if (view.getUint32(8) !== 13 || String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]) !== "IHDR") return null;
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

export type IconPngProblem = "not_png" | "wrong_size" | "too_large";

/** Whether `bytes` may be stored as the `size` image of an icon: null when it may, else why not. */
export function checkIconPng(bytes: Uint8Array, size: IconSize): IconPngProblem | null {
  if (bytes.byteLength > ICON_MAX_BYTES[size]) return "too_large";
  const d = pngDimensions(bytes);
  if (!d) return "not_png";
  return d.width === size && d.height === size ? null : "wrong_size";
}

/** Where the app reads a stored icon's image (the owner's card, the Look page): any member of the trip. */
export const iconImageUrl = (id: string, size: IconSize = 192) => `/api/look/icons/${id}/${size}`;
