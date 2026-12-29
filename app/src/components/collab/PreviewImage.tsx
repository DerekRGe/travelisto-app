import clsx from "clsx";
import { useState } from "react";

/** Only pictures the server stored for a link preview (worker/link-preview.ts): never a site's own address. */
const OURS = /^\/api\/link-preview\/img\/[0-9a-f]{40}$/;

/**
 * A pasted link's picture, served by this app. Renders nothing when there is none, when the address isn't one of
 * ours (an idea saved before pictures were kept), or when it fails to load (offline). Decorative: the title beside it
 * says what the link is.
 *
 *   <PreviewImage src={item.preview_image} className="size-16" />
 */
export function PreviewImage({ src, className }: { src?: string | null; className?: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (!src || !OURS.test(src) || failed === src) return null;
  return <img src={src} alt="" loading="lazy" decoding="async" onError={() => setFailed(src)} className={clsx("shrink-0 rounded-md border border-line bg-sunken object-cover", className)} />;
}
