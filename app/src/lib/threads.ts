import { hashId } from "@/shared/safe-decode";

/**
 * One discussion thread per decision (post-trip review C4). A question in the open-questions list that links to a
 * proposal (`/approvals#<id>`) or a plan item (`/hotels#<id>`) is discussed in that proposal's or item's own thread,
 * so the Decisions page and the card show the same conversation. Comments stored on the question itself (`q:<id>`)
 * stay and show in that thread too; nothing is moved or deleted.
 */
export function questionTarget(html: string, known: { items: ReadonlySet<string> | ReadonlyMap<string, unknown>; changesets: ReadonlySet<string> }): string | undefined {
  for (const m of html.matchAll(/href="([^"]+)"/g)) {
    const href = m[1].replace(/&amp;/g, "&");
    if (!href.startsWith("/")) continue;
    const hash = href.split("#")[1];
    if (!hash) continue;
    const id = hashId(hash);
    if (!id) continue;
    if (href.startsWith("/approvals") && known.changesets.has(id)) return id;
    if (known.items.has(id)) return id;
  }
  return undefined;
}

/** The thread for an open question: its subject's thread when it links to one, else its own `q:` thread. */
export function questionThread(q: { id: string; html: string }, known: Parameters<typeof questionTarget>[1]): { targetId: string; alsoShow: string[] } {
  const own = `q:${q.id}`;
  const about = questionTarget(q.html, known);
  return about ? { targetId: about, alsoShow: [own] } : { targetId: own, alsoShow: [] };
}
