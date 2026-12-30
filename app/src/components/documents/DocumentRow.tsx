/**
 * One document in the Documents page's list (docs/evidence/F.2/documents-page.md → A document's row): the hub row's shape with a meta
 * line. The whole row but its trailing control is one link to the reader, named by the title; the trailing control is "Edit", the
 * two move buttons while the order is being changed, or the hub row's chevron. While the order is being changed the row is not a link,
 * so a tap on a title cannot drop an unsaved order (F.8). A Prepare topic draws the same row, with the chevron (TopicDocuments).
 */
import { ChevronDown, ChevronRight, ChevronUp, CloudOff, FileText, Languages, UsersRound } from "lucide-react";
import { useId, type ReactNode } from "react";
import { Link } from "react-router";
import { lang, t } from "@/i18n";
import { documentFileFor, documentPath, documentTitle, type DocumentNews } from "@/lib/documents";
import { iconOnly } from "@/components/ui/iconOnly";
import { useSwitch } from "@/lib/switches";
import { tripSettings } from "@/shared/trip-settings";
import type { TripDocument } from "@/shared/trip-documents";
import { formatSize, languageWords, whenWords } from "./words";

export type RowEnd =
  | { kind: "edit"; onEdit: () => void }
  | { kind: "move"; onUp: () => void; onDown: () => void; first: boolean; last: boolean }
  | { kind: "open" };

export function DocumentRow({
  doc,
  news,
  audience,
  notSaved,
  end,
}: {
  doc: TripDocument;
  news: DocumentNews;
  /** "For Blair and Casey", "Just for you"; null for a document for every traveler. */
  audience: string | null;
  /** Offline, and this device has no copy of it. */
  notSaved: boolean;
  end: RowEnd;
}) {
  const id = useId();
  const noteOn = useSwitch("document-change-note");
  const reader = lang();
  const title = documentTitle(doc, reader);
  const file = documentFileFor(doc, reader);
  const langs = languageWords(doc, reader, tripSettings().languages);
  const w = t.documents.row;
  // The meta line: each part whole, the "·" kept with the part before it, so a narrow screen wraps between parts, never inside one.
  const parts: ReactNode[] = [
    langs.titleIn && (
      <span key="title-in" className="inline-flex items-center gap-1">
        <Languages size={14} className="text-ink-3" aria-hidden />
        {langs.titleIn}
      </span>
    ),
    langs.files && (
      <span key="files" className="inline-flex items-center gap-1">
        {!langs.titleIn && langs.only && <Languages size={14} className="text-ink-3" aria-hidden />}
        {langs.files}
      </span>
    ),
    file && <span key="size">{formatSize(file.file.size)}</span>,
    <span key="when">{whenWords(doc)}</span>,
  ].filter(Boolean);

  const ordering = end.kind === "move";
  const bodyClass = "flex min-h-16 min-w-0 flex-1 items-start gap-3 py-3 pl-4 pr-2";
  const body = (
    <>
        <FileText size={20} className="mt-0.5 shrink-0 text-ink-3" aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="block [overflow-wrap:anywhere]">
            <span id={`${id}-title`} lang={title.lang} className="text-copy leading-snug font-semibold text-ink">
              {title.title}
            </span>
            {news && (
              // Something new is a state, not an action: the highlight role, as Home's change line and the hub notes say it (F.8),
              // drawn as the small pill Home's planning rows use for a count, so it is seen on a long list (issue #85).
              <span id={`${id}-news`} data-news={news} className="ml-2 inline-block rounded-full bg-highlight-soft px-2 py-0.5 align-middle text-xs font-semibold whitespace-nowrap text-highlight">
                {news === "new" ? w.new : w.newVersion}
              </span>
            )}
          </span>
          <span id={`${id}-meta`} className="mt-1 grid gap-1 text-meta leading-snug text-ink-2">
            <span className="flex flex-wrap gap-x-1">
              {parts.map((p, i) => (
                <span key={i} className="inline-flex items-center gap-1 whitespace-nowrap">
                  {p}
                  {i < parts.length - 1 && <span aria-hidden> ·</span>}
                </span>
              ))}
            </span>
            {/* What the owner said changed (R.11), only while this reader has the new version still to see. */}
            {noteOn && news === "newVersion" && doc.changeNote && <span className="text-ink [overflow-wrap:anywhere]">{t.documents.changed(doc.changeNote)}</span>}
            {audience && (
              <span className="flex items-center gap-1">
                <UsersRound size={14} className="shrink-0 text-ink-3" aria-hidden />
                {audience}
              </span>
            )}
            {notSaved && (
              <span className="flex items-center gap-1">
                <CloudOff size={14} className="shrink-0 text-ink-3" aria-hidden />
                {w.notSaved}
              </span>
            )}
          </span>
        </span>
    </>
  );

  return (
    <li className={`flex items-start transition-colors duration-(--motion-fast) ${ordering ? "" : "hover:bg-sunken"}`}>
      {ordering ? (
        <span data-doc={doc.id} className={bodyClass}>
          {body}
        </span>
      ) : (
        <Link
          to={documentPath(doc.id)}
          data-doc={doc.id}
          aria-labelledby={`${id}-title${news ? ` ${id}-news` : ""}`}
          aria-describedby={`${id}-meta`}
          className={bodyClass}
        >
          {body}
        </Link>
      )}
      <RowEndControl end={end} title={title.title} />
    </li>
  );
}

function RowEndControl({ end, title }: { end: RowEnd; title: string }) {
  if (end.kind === "edit")
    return (
      <button type="button" onClick={end.onEdit} aria-label={t.documents.editLabel(title)} className="btn btn-ghost btn-sm hit mt-2.5 mr-2 shrink-0">
        {t.documents.edit}
      </button>
    );
  if (end.kind === "move") {
    const up = t.documents.moveUp(title);
    const down = t.documents.moveDown(title);
    return (
      <span className="mt-1.5 mr-2 flex shrink-0">
        <button type="button" onClick={end.onUp} disabled={end.first} data-move="up" aria-label={up} title={up} className="btn btn-ghost size-11 rounded-full p-0" {...iconOnly("move")}>
          <ChevronUp size={18} aria-hidden />
        </button>
        <button type="button" onClick={end.onDown} disabled={end.last} data-move="down" aria-label={down} title={down} className="btn btn-ghost size-11 rounded-full p-0" {...iconOnly("move")}>
          <ChevronDown size={18} aria-hidden />
        </button>
      </span>
    );
  }
  return <ChevronRight size={18} className="mt-4 mr-4 shrink-0 text-ink-3" aria-hidden />;
}
