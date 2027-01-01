import { useSwitch } from "@/lib/switches";
import type { ReactNode } from "react";
import { navForGroup } from "@/app/nav";
import { useContent } from "@/lib/content";
import { isPageWordKey } from "@/shared/page-words";
import { GroupDocs } from "./DocList";
import { PageHeader } from "./PageHeader";

/**
 * Standard frame for a feature page: header (title, and the
 * trip's own word for the page when it has one) and your content. The group's markdown docs
 * ("Guides & notes") are off by default; opt in with `showDocs` only where
 * they add something the page doesn't already show.
 *
 *   export default function FoodPage() {
 *     return (
 *       <FeatureScaffold group="food" about="Where and what we eat.">
 *         …rich view…
 *       </FeatureScaffold>
 *     );
 *   }
 */
export function FeatureScaffold({
  group,
  title,
  about,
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
  /** What the page is for (PageHeader's `about`). */
  about?: string;
  /** Something the page has to say today ("2 need your answer"), always shown. */
  lede?: string;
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
  const clear = useSwitch("clear-pages");
  return (
    <>
      <PageHeader
        word={isPageWordKey(group) ? group : undefined}
        title={title ?? nav?.label ?? group}
        about={about ?? (clear ? undefined : nav?.blurb)}
        lede={lede}
        phoneLede={phoneLede}
        actions={actions}
      />
      {children}
      {showDocs && <GroupDocs group={group} title={docsTitle} exclude={docsExclude} className="mt-10" />}
    </>
  );
}
