import { useId, useRef, useState } from "react";
import { checkLookImage, LOOK_IMAGE_MAX_BYTES, LookImageId } from "@/shared/look-image";
import type { Theme } from "@/shared/theme";
import type { LookText } from "./text";

/** Artwork is shared with the gallery. Uploading changes this preview; saving the trip is a separate action. */
export function LookImageUpload({ theme, onChange, text }: { theme: Theme; onChange: (theme: Theme) => void; text: LookText }) {
  const uid = useId();
  const latest = useRef(theme);
  latest.current = theme;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const upload = async (file: File | undefined, kind: "backdrop" | "hero") => {
    if (!file) return;
    setBusy(true);
    setError(false);
    try {
      if (file.size > LOOK_IMAGE_MAX_BYTES) throw new Error("image too large");
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (checkLookImage(bytes)) throw new Error("invalid image");
      const res = await fetch("/api/portal/look-images", { method: "POST", headers: { "content-type": "image/png", accept: "application/json" }, body: file });
      if (!res.ok) throw new Error("upload failed");
      const body = await res.json() as { id: unknown };
      const id = LookImageId.parse(body.id);
      const current = latest.current;
      const art = { ...current.art };
      if (kind === "backdrop") art.backdrop = { size: [320, 320], paths: [], image: id };
      else art.hero = { strokes: [], image: id, mark: current.art?.hero?.mark ?? [{ circle: [32, 32, 15], paint: "glyph-stroke", w: 3 }] };
      onChange({ ...current, [kind]: "own", art });
    } catch { setError(true); }
    finally { setBusy(false); }
  };
  return (
    <fieldset disabled={busy} className="grid gap-3">
      <legend className="label mb-2">{text.uploadArt}</legend>
      <p className="text-meta text-ink-3" id={`${uid}-help`}>{text.uploadArtHelp}</p>
      {(["backdrop", "hero"] as const).map((kind) => (
        <label key={kind} className="grid gap-1">
          <span className="label">{kind === "backdrop" ? text.uploadBackdrop : text.uploadDrawing}</span>
          <input type="file" accept="image/png" className="field" aria-describedby={`${uid}-help`} onChange={(e) => { const file = e.currentTarget.files?.[0]; e.currentTarget.value = ""; void upload(file, kind); }} />
        </label>
      ))}
      {busy && <p role="status" className="text-meta text-ink-3">{text.uploadingArt}</p>}
      {error && <p role="alert" className="text-meta text-ink">{text.uploadArtFailed}</p>}
    </fieldset>
  );
}
