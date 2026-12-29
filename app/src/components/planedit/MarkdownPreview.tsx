import { useEffect, useState } from "react";
import { t } from "@/i18n";
import { DocContent } from "../DocContent";

type Render = (md: string, ctx: { file: string; slug: string }, st: { errors: string[]; pathToSlug: Map<string, string> }) => { html: string };

/** The renderer is loaded the first time someone opens a preview, so the edit screen's own bundle does not carry it. */
let loaded: Promise<Render> | null = null;
const renderer = (): Promise<Render> => {
  loaded ??= import("@/shared/plan/markdown").then((m) => m.renderMarkdown as Render);
  return loaded;
};

/** A page's markdown as the published page will show it (same renderer as the builder, shown the way the app shows page html). */
export function MarkdownPreview({ markdown, id }: { markdown: string; id: string }) {
  const [html, setHtml] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    renderer()
      .then((render) => {
        if (live) setHtml(render(markdown, { file: "preview.md", slug: "preview" }, { errors: [], pathToSlug: new Map() }).html);
      })
      .catch(() => {
        loaded = null;
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, [markdown]);

  return (
    <section id={id} aria-label={t.planEdit.form.preview.label} className="card min-w-0 p-3" data-testid="markdown-preview">
      {failed ? (
        <p role="alert" className="text-sm problem">{t.planEdit.form.preview.failed}</p>
      ) : html === null ? null : markdown.trim() === "" ? (
        <p className="text-sm text-ink-3">{t.planEdit.form.preview.empty}</p>
      ) : (
        <DocContent html={html} tasks={false} />
      )}
    </section>
  );
}
