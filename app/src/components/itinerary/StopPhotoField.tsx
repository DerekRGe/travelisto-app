/**
 * A photo for a stop someone typed in, as a field of the form that adds or changes it. The form keeps the picked file and sends it once the
 * stop is saved (lib/own-photo.ts).
 *
 *   <StopPhotoField value={file} onChange={setFile} current={v.photo} />
 */
import { Camera } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { t } from "@/i18n";
import type { Photo } from "@/lib/images";

export function StopPhotoField({ value, onChange, current }: { value: File | undefined; onChange: (f: File | undefined) => void; /** The photo the stop shows now. */ current?: Photo }) {
  const id = useId();
  const [preview, setPreview] = useState<string>();
  useEffect(() => {
    if (!value) return setPreview(undefined);
    const url = URL.createObjectURL(value);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [value]);
  const w = t.itinerary.edits;
  const shown = preview ?? current?.thumb;
  return (
    <div>
      <p className="text-sm font-medium text-ink">{w.photoLabel}</p>
      <div className="mt-1.5 flex flex-wrap items-center gap-3">
        {shown && <img src={shown} alt={preview ? w.photoPicked : ""} className="size-16 rounded-xl object-cover" />}
        <input
          id={id}
          type="file"
          accept="image/*"
          className="peer sr-only"
          onChange={(x) => {
            const picked = x.currentTarget.files?.[0];
            x.currentTarget.value = "";
            if (picked) onChange(picked);
          }}
        />
        <label htmlFor={id} className="btn btn-secondary min-h-11 cursor-pointer gap-1.5 peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent">
          <Camera size={16} aria-hidden /> {shown ? w.photoChange : w.photoAdd}
        </label>
        {value && (
          <button type="button" className="btn btn-ghost min-h-11" onClick={() => onChange(undefined)}>
            {t.common.remove}
          </button>
        )}
      </div>
    </div>
  );
}
