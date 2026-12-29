import type { ReactNode } from "react";

/**
 * One heading scale on every admin page (roadmap D.14, P-F21, P-F22): the page title (AdminHeading), a section's heading in the
 * heading font at the trip app's section size (as `SectionTitle`), and a card's title in the heading font at `text-lead`, the same
 * on every page. Nothing smaller than the labels under it, and no small label above it.
 */
export const ADMIN_SECTION_TITLE = "font-display text-xl font-medium text-ink";
export const ADMIN_CARD_TITLE = "font-display text-lead font-medium text-ink";

/** A section's heading, with an optional quiet count beside it. */
export function AdminSectionTitle({ id, children, aside, className = "mb-3" }: { id?: string; children: ReactNode; aside?: ReactNode; className?: string }) {
  return (
    <h2 className={`flex flex-wrap items-baseline justify-between gap-x-3 ${ADMIN_SECTION_TITLE} ${className}`}>
      <span id={id}>{children}</span>
      {aside != null && aside !== false && <span className="font-sans text-sm font-normal text-ink-3">{aside}</span>}
    </h2>
  );
}
