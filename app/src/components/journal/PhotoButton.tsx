/**
 * "Photo": the quickest way into the journal (post-trip B4). One tap opens the phone's own photo picker (camera roll
 * or camera); the chosen photos open the journal composer already about this stop and day, ready to post with or
 * without words. Travelers only: renders nothing for family, a preview or "View as family".
 *
 *   <PhotoButton date="2026-11-10" itemId="bj-duck" />                  // a stop
 *   <PhotoButton date={today} variant="tile" label="Add today's photos" /> // Home
 */
import clsx from "clsx";
import { Camera } from "lucide-react";
import { useId } from "react";
import { t } from "@/i18n";
import { openJournalComposer, useJournalComposer } from "@/lib/journal-composer";
import { track } from "@/lib/track";
import { ACTION_TILE, TILE_ICON } from "@/components/ui/tile";

export interface PhotoButtonProps {
  /** The trip day (trip date) the photos are about. */
  date?: string;
  /** The plan item (data row id) they're about. */
  itemId?: string;
  /** Visible label; defaults to "Photo". */
  label?: string;
  /** "button" (default): a small secondary button. "tile": a large square for a grid of actions. */
  variant?: "tile" | "button";
  className?: string;
}

export function PhotoButton({ date, itemId, label, variant = "button", className }: PhotoButtonProps) {
  const { available } = useJournalComposer();
  const id = useId();
  if (!available) return null;
  const text = label ?? t.journal.photo;
  return (
    // A label around the file input, so the tap itself opens the picker (a script can't open it on every phone).
    <label
      htmlFor={id}
      title={t.journal.photoButton}
      className={clsx(
        "press hit cursor-pointer focus-within:outline-2 focus-within:outline-accent",
        variant === "tile" ? ACTION_TILE : "btn btn-secondary btn-sm",
        className,
      )}
    >
      <Camera size={variant === "tile" ? TILE_ICON : 15} aria-hidden />
      <span>{text}</span>
      <input
        id={id}
        type="file"
        accept="image/*"
        multiple
        className="sr-only"
        aria-label={label ? `${label}: ${t.journal.photoButton}` : t.journal.photoButton}
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          if (!files.length) return;
          track("journal.photo_button", { detail: variant });
          openJournalComposer({ date, itemId, files });
        }}
      />
    </label>
  );
}
export { openJournalComposer } from "@/lib/journal-composer";
