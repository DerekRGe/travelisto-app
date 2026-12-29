import clsx from "clsx";
import type { LucideIcon } from "lucide-react";

/** Muted type colours for leading tiles (index.css --tone-*). Never positive or amber: those mean state and warnings. */
export type Tone = "red" | "gold" | "clay" | "plum" | "blue" | "teal" | "sand" | "ink";

/**
 * The 40px tinted square at the start of a list card: what the item IS
 * (hotel, starred restaurant, sight, show…), so a long list has shapes and
 * colours to scan by before anyone reads a word.
 *   <IconTile icon={BedDouble} tone="gold" />
 */
export function IconTile({ icon: Icon, tone = "sand", className }: { icon: LucideIcon; tone?: Tone; className?: string }) {
  return (
    <span className={clsx("tile", className)} style={{ "--tone": `var(--tone-${tone})` } as React.CSSProperties} aria-hidden>
      <Icon size={20} strokeWidth={1.9} />
    </span>
  );
}
