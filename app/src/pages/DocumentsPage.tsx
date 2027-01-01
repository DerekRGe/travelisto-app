/**
 * The Documents page (`/documents`, roadmap F.4), built to docs/evidence/F.2/documents-page.md: the trip's documents this person may
 * see, in the order an owner set, as one card of rows (the hub list's shape); Add, Edit on a row and Change order
 * (applied with Save order) for owners only (decided 2026-12-09); a traveler reads. Every state: loading, failed, offline with and
 * without a list, empty in each role's words.
 *
 * Surface mode: Read, with a little Operate for the people who add. The add and edit form is `components/documents/DocumentForm`.
 */
import { CloudOff, Plus } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { DocumentForm } from "@/components/documents/DocumentForm";
import { DocumentRow, type RowEnd } from "@/components/documents/DocumentRow";
import { audienceWords } from "@/components/documents/words";
import { useMedia } from "@/components/explore/ViewToggle";
import { SM_UP } from "@/lib/breakpoints";
import { useDeviceOnline } from "@/lib/device-online";
import { LoadError } from "@/components/LoadError";
import { PageHeader } from "@/components/PageHeader";
import { RoleEmptyState } from "@/components/RoleEmptyState";
import { Skeleton } from "@/components/Skeleton";
import { lang, t } from "@/i18n";
import { documentNews, documentTitle, reorderDocuments, useDocuments, useDocumentsVisit } from "@/lib/documents";
import { useSavedDocuments } from "@/lib/documents-saved";
import { usePeople } from "@/lib/people";
import { toast } from "@/lib/toast";
import type { TripDocument } from "@/shared/trip-documents";

export default function DocumentsPage() {
  const people = usePeople();
  const { documents, status, reload } = useDocuments();
  const seen = useDocumentsVisit(documents);
  const saved = useSavedDocuments();
  const wide = useMedia(SM_UP);

  // Offline as soon as the device says so, not only after a request failed: Add, Edit and Change order need signal (F.8).
  const deviceOnline = useDeviceOnline();
  const offline = status === "offline" || people.connection === "offline" || !deviceOnline;
  // Adding and editing are an owner's (decided 2026-12-09; the Worker refuses anyone else). A traveler reads.
  const owner = people.isTraveler && !people.isFamily && !people.readOnly && !!people.me?.admin;
  const canAdd = owner;

  // The form: closed, adding (null), or editing a document.
  const [form, setForm] = useState<{ open: boolean; doc: TripDocument | null }>({ open: false, doc: null });
  const openAdd = () => setForm({ open: true, doc: null });
  // Change order: the ids in the order being made, or null when not ordering.
  const [order, setOrder] = useState<string[] | null>(null);
  const [orderFailed, setOrderFailed] = useState(false);
  const [savingOrder, setSavingOrder] = useState(false);
  const [focus, setFocus] = useState<{ id: string; move?: "up" | "down" } | null>(null);
  // What a move did, said to a screen reader ("Moved … to 2 of 4").
  const [moved, setMoved] = useState("");
  const listRef = useRef<HTMLUListElement>(null);

  // The reader's own code, fetched while there is signal: a row opened later with none then reaches the reader's "Not saved on this
  // device" instead of the app's "needs a connection" page (F.8). The viewer, PDF.js, stays in its own chunk until a file opens.
  useEffect(() => {
    void import("./DocumentReaderPage").catch(() => {});
  }, []);

  // After a save, a move or a close: put focus where the person was (form.md: "focus goes to the new or changed row").
  useEffect(() => {
    if (!focus) return;
    const row = listRef.current?.querySelector<HTMLElement>(`[data-doc="${CSS.escape(focus.id)}"]`);
    const li = row?.closest("li");
    const target = focus.move ? (li?.querySelector<HTMLButtonElement>(`button[data-move="${focus.move}"]:not(:disabled)`) ?? li?.querySelector<HTMLButtonElement>("button[data-move]:not(:disabled)")) : row;
    target?.focus();
    setFocus(null);
  }, [focus]);

  const shown = useMemo(() => {
    if (!documents || !order) return documents;
    const at = new Map(documents.map((d) => [d.id, d]));
    return order.map((id) => at.get(id)).filter((d): d is TripDocument => !!d);
  }, [documents, order]);


  const move = (id: string, by: -1 | 1) => {
    if (!order) return;
    const i = order.indexOf(id);
    const j = i + by;
    if (i < 0 || j < 0 || j >= order.length) return;
    const next = [...order];
    [next[i], next[j]] = [next[j], next[i]];
    setOrder(next);
    const doc = documents?.find((d) => d.id === id);
    if (doc) setMoved(t.documents.moved(documentTitle(doc, lang()).title, j + 1, next.length));
    setOrderFailed(false);
    setFocus({ id, move: by < 0 ? "up" : "down" });
  };

  const saveOrder = async () => {
    if (!order || savingOrder) return;
    setSavingOrder(true);
    const r = await reorderDocuments(order);
    setSavingOrder(false);
    if (!r.ok) {
      // The new order stays on screen; the words say it was not saved.
      setOrderFailed(true);
      return;
    }
    setOrder(null);
    toast.success(t.documents.orderSaved);
  };

  const rowEnd = (doc: TripDocument, i: number, count: number): RowEnd => {
    if (order) return { kind: "move", onUp: () => move(doc.id, -1), onDown: () => move(doc.id, 1), first: i === 0, last: i === count - 1 };
    if (owner && !offline) return { kind: "edit", onEdit: () => setForm({ open: true, doc }) };
    return { kind: "open" };
  };

  const empty = documents?.length === 0;
  const someNotSaved = offline && saved.known && !!documents?.some((d) => !saved.has(d));
  const showAdd = canAdd && !empty && status !== "idle" && !order;
  const addButton = showAdd && (
    <div className="grid justify-items-start gap-2">
      <button type="button" className="btn btn-secondary" onClick={openAdd} disabled={offline} aria-describedby={offline ? "documents-offline-add" : undefined}>
        <Plus size={16} aria-hidden /> {t.documents.add}
      </button>
      {offline && (
        <p id="documents-offline-add" className="text-meta text-ink-2">
          {t.documents.offlineAdd}
        </p>
      )}
    </div>
  );
  const canOrder = owner && !offline && (documents?.length ?? 0) > 1;
  const orderButton = canOrder && !order && (
    <button
      type="button"
      className="btn btn-ghost btn-sm hit"
      onClick={() => {
        setOrder(documents!.map((d) => d.id));
        setOrderFailed(false);
      }}
    >
      {t.documents.order}
    </button>
  );

  return (
    <div>
      <PageHeader word="documents" title={t.documents.title} about={t.documents.lede} phoneLede="full" art={!empty && !order} actions={wide ? addButton || undefined : undefined} />
      {!wide && addButton && <div className="-mt-1 mb-5">{addButton}</div>}

      <div className="max-w-2xl">
        {status === "idle" ? (
          <RoleEmptyState words={t.empty.documents} />
        ) : !documents ? (
          status === "failed" ? (
            <LoadError message={t.documents.failed} onRetry={() => void reload()} />
          ) : status === "offline" ? (
            <LoadError message={t.documents.offlineNone} />
          ) : (
            <div role="status" aria-busy className="card divide-y divide-line overflow-hidden">
              <span className="sr-only">{t.documents.loading}</span>
              {[0, 1, 2].map((i) => (
                <div key={i} className="flex min-h-16 items-start gap-3 px-4 py-3.5" aria-hidden>
                  <Skeleton className="size-5 shrink-0 rounded" />
                  <div className="grid flex-1 gap-2">
                    <Skeleton className="h-4 w-3/5 rounded" />
                    <Skeleton className="h-3 w-4/5 rounded" />
                  </div>
                </div>
              ))}
            </div>
          )
        ) : empty ? (
          <RoleEmptyState
            words={t.empty.documents}
            step={
              canAdd && !offline
                ? (label) => (
                    <button type="button" className="btn btn-secondary" onClick={openAdd}>
                      <Plus size={16} aria-hidden /> {label}
                    </button>
                  )
                : undefined
            }
          />
        ) : (
          <>
            {someNotSaved && (
              <p role="status" className="mb-4 flex items-start gap-3 rounded-xl bg-sunken px-4 py-3 text-sm text-ink-2">
                <CloudOff size={16} className="mt-0.5 shrink-0 text-ink-3" aria-hidden />
                <span className="min-w-0 flex-1">{t.documents.offlineSome}</span>
              </p>
            )}
            {orderButton && <div className="mb-2 flex justify-end">{orderButton}</div>}
            {order && (
              // While ordering, Save order and Cancel sit where Change order was, above the list: in view on a phone, where the
              // end of the list is under the tab bar (F.8).
              <div className="mb-3 grid gap-2">
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
                  <p className="text-meta text-ink-2">{t.documents.orderHelp}</p>
                  <div className="ml-auto flex gap-2">
                    <button
                      type="button"
                      className="btn btn-ghost"
                      onClick={() => {
                        setOrder(null);
                        setOrderFailed(false);
                      }}
                    >
                      {t.documents.orderCancel}
                    </button>
                    <button type="button" className="btn btn-primary" onClick={() => void saveOrder()} disabled={savingOrder}>
                      {t.documents.orderSave}
                    </button>
                  </div>
                </div>
                {orderFailed && (
                  <p role="alert" className="text-sm problem">
                    {t.documents.orderFailed}
                  </p>
                )}
              </div>
            )}
            <p role="status" className="sr-only">
              {order ? moved : ""}
            </p>
            <ul ref={listRef} className="card divide-y divide-line overflow-hidden" aria-label={t.documents.title}>
              {shown!.map((doc, i, all) => (
                <DocumentRow
                  key={doc.id}
                  doc={doc}
                  news={documentNews(doc, seen)}
                  audience={audienceWords(doc, people.myId, people.personName)}
                  notSaved={offline && saved.known && !saved.has(doc)}
                  end={rowEnd(doc, i, all.length)}
                />
              ))}
            </ul>
          </>
        )}
      </div>

      {canAdd && (
        <DocumentForm
          open={form.open}
          doc={form.doc}
          onClose={() => setForm((f) => ({ ...f, open: false }))}
          onDone={(id) => {
            setForm((f) => ({ ...f, open: false }));
            if (id) setFocus({ id });
          }}
        />
      )}
    </div>
  );
}
