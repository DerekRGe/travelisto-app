import clsx from "clsx";
import { Children, type ReactNode } from "react";
import { useMedia } from "./explore/ViewToggle";

/**
 * Two-column card list from `md` up, one column below. Cards side by side are one height (DESIGN.md, decided 2026-12-18): a real grid row is
 * as tall as its tallest card and every card in it stretches to that height. This was once two separate column stacks, to avoid the space a
 * short card leaves beside a long or expanded one; that made cards side by side different heights, which the design rules out.
 *
 *   <CardGrid>{items.map((i) => <ItemCard key={i.id} … />)}</CardGrid>
 *   <CardGrid as="ul" gap="gap-3">…<li>…</li></CardGrid>
 *   <CardGrid wrap={(c) => <AnimatePresence>{c}</AnimatePresence>}>…</CardGrid>
 */
export function CardGrid({
  children,
  className,
  gap = "gap-2",
  as: Tag = "div",
  breakpoint = "(min-width: 48rem)",
  wrap = (c) => c,
  single = false,
}: {
  children: ReactNode;
  className?: string;
  /** Tailwind gap class, between the cards. */
  gap?: string;
  as?: "div" | "ul" | "ol";
  breakpoint?: string;
  /** Always one column. */
  single?: boolean;
  /** Wraps the cards (e.g. AnimatePresence). */
  wrap?: (children: ReactNode[]) => ReactNode;
}) {
  const wide = useMedia(breakpoint);
  const items = Children.toArray(children);
  return <Tag className={clsx("grid", !single && wide && items.length >= 2 && "grid-cols-2", gap, className)}>{wrap(items)}</Tag>;
}
