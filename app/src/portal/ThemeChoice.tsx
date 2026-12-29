import { useMemo, useRef } from "react";
import { LookPicker, type GallerySave, type LookStart } from "@/components/look/LookPicker";
import type { GalleryLook } from "@/shared/portal";
import type { Theme } from "@/shared/theme";
import { NEUTRAL_THEME } from "@/shared/theme-presets";
import { ApiError, portalApi } from "./api";
import { lookText, newTripText } from "./text";

const PLAIN = "plain";

const startOf = (l: GalleryLook): LookStart => ({ key: l.id, name: l.name, theme: l.theme, tag: l.mine ? "mine" : l.builtIn ? "builtIn" : undefined });

/**
 * The look of a new trip (roadmap 4.2): the shared theme picker, with the gallery's looks as places to start. `value` is the chosen
 * gallery key (null: the plain default) and `custom` the whole theme when the person adjusted it; the form sends the custom theme
 * when there is one, the key when there is not. A look saved to the gallery here is handed up (`onSaved`) and joins `looks` at once.
 */
export function ThemeChoice({
  looks,
  value,
  custom,
  onChange,
  onSaved,
  failed,
  error,
}: {
  looks: GalleryLook[];
  value: string | null;
  custom: Theme | null;
  onChange: (id: string | null, custom: Theme | null) => void;
  onSaved: (look: GalleryLook) => void;
  failed?: boolean;
  error?: string;
}) {
  const t = newTripText();
  const text = lookText();
  const justSaved = useRef<GalleryLook | null>(null);
  const starts = useMemo<LookStart[]>(() => [{ key: PLAIN, name: text.plain, theme: NEUTRAL_THEME, tag: "builtIn" }, ...looks.map(startOf)], [looks, text]);
  const startKey = value ?? PLAIN;
  const start = starts.find((s) => s.key === startKey) ?? starts[0];
  const theme = custom ?? start.theme;

  const save: GallerySave = async (name, th) => {
    try {
      const l = await portalApi.saveLook(name, th);
      justSaved.current = l;
      onSaved(l);
      // The saved look is now the place to start from, with the adjustments in it: chosen, and nothing left to send but its key.
      return { ok: true, started: startOf(l) };
    } catch (e) {
      const code = e instanceof ApiError ? e.code : "network";
      const field = e instanceof ApiError ? (e.fields?.name ?? "") : "";
      return { ok: false, message: code === "too_many" ? text.galleryLimit : code === "rate_limited" ? text.galleryBusy : code === "name" ? (text.nameErrors[field] ?? text.galleryFailed) : text.galleryFailed };
    }
  };

  const changed = (next: Theme, key: string) => {
    const known = starts.find((s) => s.key === key) ?? (justSaved.current?.id === key ? startOf(justSaved.current) : undefined);
    onChange(key === PLAIN ? null : key, known && known.theme === next ? null : next);
  };

  return (
    <fieldset className="grid gap-3">
      <legend className="sr-only">{t.steps.look}</legend>
      {failed && (
        <p role="alert" className="text-sm problem">
          {t.looksFailed}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm problem" data-testid="look-error">
          {error}
        </p>
      )}
      <LookPicker text={text} starts={starts} theme={theme} startKey={startKey} onChange={changed} saveToGallery={save} level={3} />
    </fieldset>
  );
}
