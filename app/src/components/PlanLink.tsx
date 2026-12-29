/**
 * A link the plan holds: a prep task's `link`, a day's stop's `link` (src/shared/schema.ts). Where it goes decides how it opens:
 *
 *   /documents/<id>   a trip document (roadmap F.7): opened in the app's reader, named by its title in the reader's language; never
 *                     offered to a follower, who cannot open documents
 *   /bookings, …      another page of the app, opened in the app (named by `label`)
 *   https://…         another site, in a new tab
 *
 * Anything else (another scheme, a protocol-relative address) is not a link the plan may hold, and nothing is drawn.
 */
import { safeDecode } from "@/shared/safe-decode";
import { ArrowRight, ExternalLink, FileText } from "lucide-react";
import { Link } from "react-router";
import { lang } from "@/i18n";
import { documentPath, documentTitle, useDocuments } from "@/lib/documents";
import { useOptionalPeople } from "@/lib/people";
import { isAppAddress } from "@/shared/schema";

const DOCUMENT = /^\/documents\/([^/?#]+)$/;

export function PlanLink({ href, label, onClick, className = "btn btn-secondary btn-sm" }: { href: string; label: string; onClick?: () => void; className?: string }) {
  const people = useOptionalPeople();
  const { documents } = useDocuments();
  const docId = DOCUMENT.exec(href)?.[1];
  if (docId) {
    if (people?.isFamily) return null;
    const doc = documents?.find((d) => d.id === safeDecode(docId));
    const shown = doc && documentTitle(doc, lang());
    return (
      <Link to={doc ? documentPath(doc.id) : href} onClick={onClick} className={className}>
        <FileText size={14} aria-hidden />
        <span lang={shown && !shown.inReaderLang ? shown.lang : undefined} className="min-w-0 [overflow-wrap:anywhere]">
          {shown?.title || label}
        </span>
      </Link>
    );
  }
  if (isAppAddress(href))
    return (
      <Link to={href} onClick={onClick} className={className}>
        {label} <ArrowRight size={14} aria-hidden />
      </Link>
    );
  if (!/^https?:\/\//i.test(href)) return null;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={className}>
      {label} <ExternalLink size={14} aria-hidden />
    </a>
  );
}
