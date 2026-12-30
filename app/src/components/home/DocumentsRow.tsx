/**
 * The Documents row on Home (roadmap F.7; the design is docs/evidence/F.2/finding.md): the Home link card, in every phase, for
 * travelers and owners only. Where it sits is each phase's Home's choice; what it says:
 *
 *   line 1   only when something changed since this person's last visit: "2 new and 1 updated since your last visit"
 *   line 2   the count, and whether they are on this device when that is known: "5 documents · all saved on this device"
 *   invite   while planning, with none yet, for someone who can add one: "Add a PDF for the group to read, like a packing list."
 *
 * Outside planning it is not shown with no documents (or before the list has loaded); after the trip it says the count only.
 */
import { ChevronRight, FileText } from "lucide-react";
import { Link } from "react-router";
import { DOCUMENTS } from "@/app/nav";
import { t } from "@/i18n";
import { countDocumentNews, useDocuments, useDocumentsSeen } from "@/lib/documents";
import { useSavedDocuments } from "@/lib/documents-saved";
import { useOptionalPeople } from "@/lib/people";
import type { PhaseMode } from "@/lib/phase";

/** "2 new and 1 updated since your last visit", or nothing when nothing changed. */
function documentsChangeLine(news: { added: number; updated: number }): string | undefined {
  const h = t.home.documents;
  const a = news.added ? h.newPart(news.added) : "";
  const b = news.updated ? h.updatedPart(news.updated) : "";
  if (a && b) return h.sinceBoth(a, b);
  return a || b ? h.since(a || b) : undefined;
}

/** What Home says about the documents in this phase, or null where it says nothing. */
export function useDocumentsWords(mode: PhaseMode): { change?: string; count: string } | null {
  const people = useOptionalPeople();
  const { documents } = useDocuments();
  const seen = useDocumentsSeen();
  const saved = useSavedDocuments();
  // Followers never (nor a traveler previewing the family view): the Worker refuses them the list anyway.
  if (!people?.isTraveler) return null;
  const docs = documents ?? [];
  const planning = mode === "planning";
  // Only an owner adds a document (decided 2026-12-09), so only an owner is invited to.
  const canAdd = !people.readOnly && !!people.me?.admin;
  if (!docs.length && !(planning && canAdd)) return null;

  const h = t.home.documents;
  const change = mode === "after" ? undefined : documentsChangeLine(countDocumentNews(docs, seen));
  const missing = docs.filter((d) => !saved.has(d)).length;
  const device = mode === "after" || !saved.known ? "" : missing === 0 ? h.saved(docs.length) : h.notSaved(missing);
  const count = docs.length ? [h.count(docs.length), device].filter(Boolean).join(" · ") : documents ? h.invite : "";
  return { change, count };
}

export function DocumentsRow({ mode, className }: { mode: PhaseMode; className?: string }) {
  const words = useDocumentsWords(mode);
  if (!words) return null;
  const { change, count } = words;
  return (
    <Link to={DOCUMENTS} className={`card press group flex min-h-20 items-center gap-3.5 p-4 transition-colors duration-(--motion-fast) hover:border-line-strong ${className ?? ""}`}>
      <span className="grid size-[44px] shrink-0 place-items-center rounded-full bg-sunken text-ink-2" aria-hidden>
        <FileText size={20} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block font-semibold text-ink">{t.shell.nav.documents.label}</span>
        {change && <span className="mt-0.5 block text-meta leading-snug font-medium text-pretty text-highlight tabular-nums">{change}</span>}
        {count && <span className="mt-0.5 block text-sm leading-snug text-pretty text-ink-2">{count}</span>}
      </span>
      <ChevronRight size={18} className="shrink-0 text-ink-3 transition-transform duration-(--motion-fast) group-hover:translate-x-0.5" aria-hidden />
    </Link>
  );
}
