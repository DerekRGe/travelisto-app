import { useId, useState } from "react";
import { t } from "@/i18n";
import { iconImages } from "@/lib/icon-image";
import { ApiError, api } from "@/lib/people-api";
import { toast } from "@/lib/toast";
import { setPageIcon } from "@/lib/trip-theme";
import type { TripLookState } from "@/shared/portal";
import { type Theme, themeVersion } from "@/shared/theme";

type Icon = TripLookState["icon"];

/**
 * The trip's icon on the owner's Look page (roadmap 5.13): the icon the app has now (the trip's own image, or the seal tile drawn from the
 * look), "Upload an image" (cut square in the browser and made into the three sizes, src/lib/icon-image.ts; it is the trip's icon at
 * once), and "Use the letters instead" while an image is set. A suggested icon from the routine is chosen on the owner's review card.
 * The picture shown is the one the Worker serves, at the same versioned address the page links (worker/theme-delivery.ts `iconVersion`).
 */
export function TripIconSection({ icon, theme, disabled, onChange }: { icon: Icon; theme: Theme; disabled: boolean; onChange: (icon: Icon) => void }) {
  const tx = t.look.icon;
  const id = useId();
  const [busy, setBusy] = useState<false | "upload" | "remove">(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const v = icon ? `${themeVersion(theme)}.${icon.id}` : themeVersion(theme);

  const upload = async (file: File | undefined) => {
    if (!file) return;
    setBusy("upload");
    setMessage(null);
    let images: Awaited<ReturnType<typeof iconImages>>;
    try {
      images = await iconImages(file);
    } catch {
      setMessage({ ok: false, text: tx.notImage });
      setBusy(false);
      return;
    }
    try {
      const r = await api<{ icon: NonNullable<Icon> }>("POST", "/api/trip/icon/upload", { images });
      onChange(r.icon);
      setPageIcon(r.icon.id);
      setMessage({ ok: true, text: tx.uploaded });
      toast.success(tx.uploaded);
    } catch (e) {
      setMessage({ ok: false, text: e instanceof ApiError && e.status === 415 ? tx.notImage : tx.failed });
    } finally {
      setBusy(false);
    }
  };

  const backToSeal = async () => {
    setBusy("remove");
    setMessage(null);
    try {
      await api("DELETE", "/api/trip/icon");
      onChange(null);
      setPageIcon(null);
      setMessage({ ok: true, text: tx.removed });
    } catch {
      setMessage({ ok: false, text: tx.failed });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby={`${id}-h`} className="grid max-w-3xl gap-3" data-testid="look-icon">
      <div className="grid gap-1">
        <h2 id={`${id}-h`} className="font-display text-xl font-medium text-ink">
          {tx.heading}
        </h2>
        <p className="text-meta text-ink-3">{tx.help}</p>
      </div>
      <div className="flex flex-wrap items-center gap-4">
        <img src={`/icons/icon-192.png?v=${v}`} alt={icon ? tx.currentImage : tx.currentSeal} width={64} height={64} className="size-16 shrink-0 rounded-xl border border-line object-cover" />
        <p className="min-w-0 flex-1 basis-48 text-copy text-ink-2">{icon ? tx.imageNote : tx.sealNote}</p>
        <div className="flex flex-wrap gap-2">
          <label className={disabled || busy ? "btn btn-secondary pointer-events-none opacity-60" : "btn btn-secondary cursor-pointer has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ink"}>
            <input
              type="file"
              accept="image/*"
              className="sr-only"
              disabled={disabled || !!busy}
              onChange={(e) => {
                const file = e.currentTarget.files?.[0];
                e.currentTarget.value = "";
                void upload(file);
              }}
            />
            {busy === "upload" ? tx.uploading : tx.upload}
          </label>
          {icon && (
            <button type="button" className="btn btn-ghost" disabled={disabled || !!busy} onClick={() => void backToSeal()}>
              {busy === "remove" ? tx.removing : tx.useSeal}
            </button>
          )}
        </div>
      </div>
      {message && (
        <p role={message.ok ? "status" : "alert"} className={message.ok ? "text-sm text-positive" : "text-sm problem"}>
          {message.text}
        </p>
      )}
    </section>
  );
}
