import type { ReactNode } from "react";
import { navForGroup } from "@/app/nav";
import { useContent } from "@/lib/content";
import { GroupDocs } from "./DocList";
import { PageHeader } from "./PageHeader";

/**
 * Standard frame for a feature page: header (title + one Chinese
 * glyph, from app/nav.ts) and your content. The group's markdown docs
 * ("Guides & notes") are off by default; opt in with `showDocs` only where
 * they add something the page doesn't already show.
 *
 *   export default function FoodPage() {
 *     return (
 *       <FeatureScaffold group="food" lede="Where and what we eat.">
 *         …rich view…
 *       </FeatureScaffold>
 *     );
 *   }
 */
export function FeatureScaffold({
  group,
  title,
  zh,
  lede,
  phoneLede,
  actions,
  children,
  showDocs = false,
  docsTitle,
  docsExclude,
}: {
  group: string;
  title?: string;
  zh?: string;
  lede?: ReactNode;
  /** On phones: "clamp" the lede to two lines (default), one line, or "hide" it (list pages, so the list starts sooner). */
  phoneLede?: "clamp" | "line" | "hide";
  actions?: ReactNode;
  children?: ReactNode;
  /** Append the group's docs list below the content. */
  showDocs?: boolean;
  docsTitle?: string;
  docsExclude?: string[];
  /** @deprecated docs are hidden by default now; use showDocs to opt in */
  hideDocs?: boolean;
}) {
  const nav = navForGroup(group);
  useContent();
  return (
    <>
      <PageHeader
        zh={zh ?? nav?.zh}
        title={title ?? nav?.label ?? group}
        lede={lede ?? nav?.blurb}
        phoneLede={phoneLede}
        actions={actions}
      />
      {children}
      {showDocs && <GroupDocs group={group} title={docsTitle} exclude={docsExclude} className="mt-10" />}
    </>
  );
}
