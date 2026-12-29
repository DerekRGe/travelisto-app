/**
 * A Prepare topic's documents (roadmap F.7; docs/evidence/F.2/finding.md, "A Prepare topic"): the trip's documents whose topic is
 * this one, between "Your tasks" and the tips, each a link to the reader. Nothing for a follower (the list is never asked for them),
 * and nothing while the list loads or when no document has this topic: a topic page never waits on it.
 *
 * A row is the Documents page's own row (`DocumentRow`) without Edit, as F.2 drew it (F.8): the title in the reader's language (else
 * the other's, marked), its languages, size and date, who it is for, New or New version, and "Not on this device yet" when offline.
 */
import { SectionTitle } from "@/components/PageHeader";
import { DocumentRow } from "@/components/documents/DocumentRow";
import { audienceWords } from "@/components/documents/words";
import { t } from "@/i18n";
import { useDeviceOnline } from "@/lib/device-online";
import { documentNews, useDocuments, useDocumentsSeen } from "@/lib/documents";
import { useSavedDocuments } from "@/lib/documents-saved";
import { useOptionalPeople } from "@/lib/people";
import type { PrepTopic } from "@/shared/schema";

export function TopicDocuments({ topic }: { topic: PrepTopic }) {
  const people = useOptionalPeople();
  const { documents, status } = useDocuments();
  const seen = useDocumentsSeen();
  const saved = useSavedDocuments();
  const deviceOnline = useDeviceOnline();
  const offline = status === "offline" || people?.connection === "offline" || !deviceOnline;
  const mine = (documents ?? []).filter((d) => d.topic === topic);
  if (!mine.length) return null;
  return (
    <section aria-labelledby="topic-documents">
      <SectionTitle id="topic-documents">{t.prepare.documents}</SectionTitle>
      <ul className="card divide-y divide-line overflow-hidden" aria-label={t.prepare.documents}>
        {mine.map((doc) => (
          <DocumentRow
            key={doc.id}
            doc={doc}
            news={documentNews(doc, seen)}
            audience={people ? audienceWords(doc, people.myId, people.personName) : null}
            notSaved={offline && saved.known && !saved.has(doc)}
            end={{ kind: "open" }}
          />
        ))}
      </ul>
    </section>
  );
}
