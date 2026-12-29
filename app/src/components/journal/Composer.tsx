/**
 * The entry form, photos first (post-trip B4): "Add photos" leads, the words are an optional caption, and a post
 * can be photos only. It lives once for the whole app (JournalComposerHost in the shell), so a Photo button on a
 * stop or on Home opens it pre-linked to that stop and day. The form stays mounted while closed, so closing it
 * keeps what was written; it is also saved on the phone as you write.
 */
import { Camera, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { useLocation, useSearchParams } from "react-router";
import { AutoTextarea } from "@/components/AutoTextarea";
import { Dialog } from "@/components/Dialog";
import { JournalItemPicker } from "@/components/family/JournalItemPicker";
import { lang as currentLang, t } from "@/i18n";
import { useContent } from "@/lib/content";
import { fmtDay, tripToday } from "@/lib/dates";
import { tripSettings } from "@/shared/trip-settings";
import { type ComposedPhoto, type JournalDraft, shrinkPhoto, type useJournal } from "@/lib/journal";
import type { ComposerRequest } from "@/lib/journal-composer";
import { itemById, kindFor } from "@/lib/journal-items";
import { useItemIndex } from "@/lib/items";
import { useConfirmFocus } from "@/lib/confirm-focus";
import { toast } from "@/lib/toast";
import { JOURNAL_CAPTION_MAX, JOURNAL_ITEMS_PER_POST, JOURNAL_KINDS, JOURNAL_PHOTOS_PER_POST, journalItemsOf, type JournalItem, type JournalKind } from "@/shared/api";
import { iconOnly } from "@/components/ui/iconOnly";

const clampDate = (d: string) => (d < tripSettings().dates.start ? tripSettings().dates.start : d > tripSettings().dates.end ? tripSettings().dates.end : d);

/**
 * A picked photo's preview. One object URL per photo for as long as it's in the form: it used to be remade (and
 * revoked) for every photo on every change, so typing a caption made the pictures flicker.
 */
export function Preview({ blob, alt }: { blob: Blob; alt: string }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const made = URL.createObjectURL(blob);
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [blob]);
  return url ? <img src={url} alt={alt} className="aspect-[4/3] w-full rounded-xl object-cover" /> : <div className="aspect-[4/3] w-full rounded-xl bg-sunken" />;
}

/** Picked photos with their captions, and the Add photos tile. With none yet the tile is the first, big thing in the form. */
export function PhotoTiles({
  photos,
  onAdd,
  onRemove,
  onCaption,
  adding,
  max = JOURNAL_PHOTOS_PER_POST,
}: { photos: ComposedPhoto[]; onAdd: (f: File[]) => void; onRemove: (id: string) => void; onCaption: (id: string, caption: string) => void; adding: boolean; max?: number }) {
  const j = t.family.journal;
  const addRef = useRef<HTMLInputElement>(null);
  return (
    <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
      {photos.map((p, i) => (
        <li key={p.id} className="space-y-1.5">
          <div className="relative">
            <Preview blob={p.blob} alt={p.caption || p.name} />
            <button
              type="button"
              className="hit absolute top-1.5 right-1.5 grid size-8 place-items-center rounded-full bg-ink/75 text-paper"
              aria-label={j.removePhoto(p.name)}
              title={j.removePhoto(p.name)}
              {...iconOnly("remove")}
              onClick={() => {
                onRemove(p.id);
                // Focus moves to the next photo's remove button, or to Add photos, never back to the top of the sheet.
                setTimeout(() => (document.querySelector<HTMLElement>(`[data-photo-remove="${photos[i + 1]?.id ?? ""}"]`) ?? addRef.current)?.focus(), 0);
              }}
              data-photo-remove={p.id}
            >
              <X size={15} aria-hidden />
            </button>
          </div>
          <input className="field w-full sm:text-xs" maxLength={JOURNAL_CAPTION_MAX} value={p.caption ?? ""} aria-label={j.captionFor(p.name)} placeholder={j.captionPlaceholder} enterKeyHint="done" onChange={(e) => onCaption(p.id, e.target.value)} />
        </li>
      ))}
      {photos.length < max && (
        // With no photos yet it's one wide tile: the first thing to tap. Camera roll or camera is the phone's own choice.
        <li className={photos.length ? "" : "col-span-full"}>
          <label
            data-journal-add-photos
            className={`press flex w-full cursor-pointer items-center justify-center rounded-xl border border-dashed border-control-edge text-center text-ink-2 focus-within:outline-2 focus-within:outline-accent ${photos.length ? "aspect-[4/3] flex-col gap-1 text-xs font-medium" : "min-h-28 flex-col gap-1.5 bg-sunken/50 text-sm"}`}
          >
            <Camera size={photos.length ? 18 : 26} aria-hidden />
            <span className={photos.length ? "" : "text-copy font-semibold text-ink"}>{adding ? j.addingPhotos : photos.length ? j.addPhotos : t.journal.addPhotosFirst}</span>
            {!photos.length && !adding && <span className="text-xs text-ink-3">{t.journal.addPhotosHint}</span>}
            <input
              ref={addRef}
              type="file"
              accept="image/*"
              multiple
              className="sr-only"
              disabled={adding}
              onChange={(e) => {
                onAdd(Array.from(e.target.files ?? []));
                e.target.value = "";
              }}
            />
          </label>
        </li>
      )}
    </ul>
  );
}

type JournalApi = ReturnType<typeof useJournal>;

/** A heading inside the form, under a hairline, as on the item sheets. */
function FormSection({ title, children }: { title: string; children: React.ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="space-y-3 border-t border-line pt-4">
      <h3 id={id} className="subhead">
        {title}
      </h3>
      {children}
    </section>
  );
}

/**
 * The entry form, in its sheet. What happened → photos → what it's about (day, linked items, or a tag) → who sees it
 * → Post. `open` shows the sheet; the form itself stays mounted, so its words survive closing it.
 */
export function Composer({
  open,
  onOpen,
  onClose,
  add,
  loadDraft,
  saveDraft,
  dropDraft,
  onContent,
  request,
  onRequestDone,
}: Pick<JournalApi, "add" | "loadDraft" | "saveDraft" | "dropDraft"> & {
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  onContent: (has: boolean) => void;
  /** Open about this day / stop, with these photos (openJournalComposer). */
  request?: ComposerRequest | null;
  onRequestDone?: (seq: number) => void;
}) {
  const j = t.family.journal;
  const { data } = useContent();
  const index = useItemIndex();
  const [params, setParams] = useSearchParams();
  const onJournal = useLocation().pathname === "/journal";
  const formId = useId();
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const [date, setDate] = useState(() => clampDate(tripToday()));
  const [items, setItems] = useState<JournalItem[]>([]);
  const [kind, setKind] = useState<JournalKind | null>(null);
  const [body, setBody] = useState("");
  const [photos, setPhotos] = useState<ComposedPhoto[]>([]);
  const [privateOnly, setPrivateOnly] = useState(false);
  const [busy, setBusy] = useState(false);
  /** Set at once on the first tap, so a double tap can't post twice before `busy` re-renders. */
  const posting = useRef(false);
  const [adding, setAdding] = useState(false);
  /** The saved draft has been read (or there is none). Nothing saves until then, so an empty form can't overwrite it. */
  const [ready, setReady] = useState(false);
  const [restored, setRestored] = useState(false);
  /** Reading the saved draft failed. It may still be there, so this form never overwrites or erases it. */
  const [draftUnread, setDraftUnread] = useState(false);
  const [photosNotKept, setPhotosNotKept] = useState(false);
  const [askDiscard, setAskDiscard] = useState(false);
  const { triggerRef: discardRef, keepRef } = useConfirmFocus(askDiscard);
  const hasContent = !!body.trim() || photos.length > 0 || items.length > 0 || !!kind;

  // While a post is being handed over, its content has already gone to the waiting list.
  useEffect(() => {
    onContent(hasContent && !busy);
  }, [hasContent, busy, onContent]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: read once, when this composer appears
  useEffect(() => {
    let current = true;
    loadDraft()
      .then((row) => {
        if (!current || !row) return;
        setDate(clampDate(row.draft.trip_date));
        setItems(journalItemsOf(row.draft));
        setKind(row.draft.kind);
        setBody(row.draft.body);
        setPrivateOnly(row.draft.travelers_only);
        setPhotos(row.photos.map((p) => ({ id: p.id, blob: p.blob, name: p.name, caption: p.caption })));
        setRestored(true);
      })
      .catch(() => {
        if (current) setDraftUnread(true);
      })
      .finally(() => {
        if (current) setReady(true);
      });
    return () => {
      current = false;
    };
  }, []);

  // "Journal about this" on an item or a stop arrives with ?item=…&date=…: that item is linked (added to a draft
  // already under way, never replacing what's there), that day chosen, and the form opens.
  useEffect(() => {
    // Only on the journal: other pages use ?date= for their own things.
    if (!onJournal) return;
    const id = params.get("item");
    const day = params.get("date");
    if (!ready || (!id && !day) || (id && index.size === 0)) return;
    const item = id ? itemById(index, id) : undefined;
    if (item) setItems((prev) => (prev.some((x) => x.id === item.id) || prev.length >= JOURNAL_ITEMS_PER_POST ? prev : [...prev, item]));
    if (day) setDate(clampDate(day));
    setParams({}, { replace: true });
    onOpen();
  }, [params, index, setParams, ready, onOpen, onJournal]);

  // A request from a Photo button or a share: link the stop, choose its day, add the photos.
  // biome-ignore lint/correctness/useExhaustiveDependencies: applied once per request, after the draft is read
  useEffect(() => {
    if (!ready || !request || (request.itemId && index.size === 0)) return;
    const item = request.itemId ? itemById(index, request.itemId) : undefined;
    if (item) setItems((prev) => (prev.some((x) => x.id === item.id) || prev.length >= JOURNAL_ITEMS_PER_POST ? prev : [...prev, item]));
    if (request.date) setDate(clampDate(request.date));
    if (request.files?.length) void addFiles(request.files);
    onRequestDone?.(request.seq);
  }, [ready, request, index]);

  // Opening the sheet puts the cursor in "What happened?", unless the person has already moved on to another field.
  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => {
      const el = bodyRef.current;
      const dialog = el?.closest("dialog");
      if (!el || !dialog?.open) return;
      // Photos come first: on a phone the keyboard would cover the Add photos tile, so the words wait their turn.
      if (!latest.current.photos.length && !latest.current.draft.body) return;
      // The dialog itself gives focus to its first button (Close); anything else was the person's own choice.
      const active = document.activeElement;
      const first = dialog.querySelector("button, [href], input, select, textarea");
      if (!active || active === document.body || active === dialog || active === first) el.focus({ preventScroll: true });
    }, 60);
    return () => clearTimeout(timer);
  }, [open]);

  // Saving runs one at a time, so a slow save can't land after a newer one.
  const draftNow = (): JournalDraft => ({ trip_date: date, kind: items.length ? null : kind, items, body, travelers_only: privateOnly });
  const canPost = !!body.trim() || photos.length > 0;
  const latest = useRef({ draft: draftNow(), photos, empty: !hasContent });
  latest.current = { draft: draftNow(), photos, empty: !hasContent };
  const chain = useRef(Promise.resolve());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const persist = useRef(() => {});
  persist.current = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const { draft, photos: pictures, empty } = latest.current;
    const named = pictures.map((p) => ({ id: p.id, blob: p.blob, name: p.name, ...(p.caption ? { caption: p.caption } : {}) }));
    chain.current = chain.current
      .then(async () => {
        if (empty) {
          await dropDraft();
          return;
        }
        try {
          await saveDraft(draft, named);
          setPhotosNotKept(false);
        } catch {
          // Storage is full or refused the photos: the words at least are kept.
          await saveDraft(draft, []);
          setPhotosNotKept(named.length > 0);
        }
      })
      .catch(() => {});
  };
  /**
   * Just posted or discarded: the saved draft is already gone. Emptying the form must not save "nothing" a moment
   * later, or it erases a draft put back since (Edit on a refused post writes one, then this form is replaced).
   */
  const cleared = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: saves when any of these changes
  useEffect(() => {
    if (!ready || draftUnread) return;
    if (cleared.current) {
      if (latest.current.empty) return;
      cleared.current = false;
    }
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => persist.current(), 400);
  }, [ready, draftUnread, date, items, kind, body, photos, privateOnly]);
  // Leaving the page or the app must not lose the last few keystrokes.
  useEffect(() => {
    const hidden = () => {
      if (document.visibilityState === "hidden" && timer.current) persist.current();
    };
    const leave = () => {
      if (timer.current) persist.current();
    };
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("pagehide", leave);
    return () => {
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("pagehide", leave);
      leave();
    };
  }, []);

  const addFiles = async (files: File[]) => {
    setAdding(true);
    let failed = false;
    try {
      // One at a time: a phone can't hold six camera photos in memory at once.
      for (const file of files) {
        try {
          const blob = await shrinkPhoto(file);
          setPhotos((prev) => (prev.length < JOURNAL_PHOTOS_PER_POST ? [...prev, { id: `pick-${crypto.randomUUID()}`, blob, name: file.name }] : prev));
        } catch {
          failed = true;
        }
      }
    } finally {
      setAdding(false);
    }
    if (failed) toast.error(j.photoFailed);
  };

  const reset = () => {
    setBody("");
    setPhotos([]);
    setKind(null);
    setItems([]);
    setPrivateOnly(false);
    setRestored(false);
    setPhotosNotKept(false);
    setAskDiscard(false);
    setDate(clampDate(tripToday()));
  };

  const discardDraft = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    chain.current = chain.current.then(dropDraft).catch(() => {});
    cleared.current = true;
    reset();
    bodyRef.current?.focus();
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canPost || posting.current || adding) return;
    posting.current = true;
    setBusy(true);
    try {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      await chain.current;
      await add({ trip_date: date, kind: items.length ? kindFor(items[0]) : kind, items, body: body.trim(), travelers_only: privateOnly, lang: currentLang() }, photos, { keepDraft: draftUnread });
      cleared.current = true;
      reset();
      onClose();
    } catch {
      toast.error(j.saveFailed);
    } finally {
      posting.current = false;
      setBusy(false);
    }
  };

  const footer = (
    <div className="w-full space-y-3">
      <label className="flex items-start gap-3 text-sm">
        <input type="checkbox" className="mt-0.5 size-5 shrink-0" checked={privateOnly} onChange={(e) => setPrivateOnly(e.target.checked)} />
        <span className="min-w-0">
          <span className="font-medium">{j.travelersOnly}</span>
          <span className="block text-ink-3" aria-live="polite">
            {privateOnly ? j.audienceTravelers : `${j.audienceFamily} ${j.commentsInstead}`}
          </span>
        </span>
      </label>
      <button type="submit" form={formId} className="btn btn-primary w-full" disabled={!canPost || busy || adding} aria-busy={busy || undefined} aria-describedby={canPost ? undefined : `${formId}-needs`}>
        {busy ? j.posting : j.post}
      </button>
      {!canPost && (
        <p id={`${formId}-needs`} className="text-center text-xs text-ink-3">
          {t.journal.needsSomething}
        </p>
      )}
    </div>
  );

  return (
    <Dialog open={open} onClose={onClose} title={j.newEntryLabel} variant="side" footer={footer}>
      <form id={formId} onSubmit={submit} className="space-y-5 pb-1">
        {draftUnread && <p className="text-sm text-ink-2">{j.draftUnreadable}</p>}
        {restored && (
          <p className="text-sm text-ink-2" role="status">
            {j.draftRestored}
          </p>
        )}
        <PhotoTiles
            photos={photos}
            adding={adding}
            onAdd={(files) => void addFiles(files)}
            onRemove={(id) => setPhotos((prev) => prev.filter((p) => p.id !== id))}
            onCaption={(id, caption) => setPhotos((prev) => prev.map((p) => (p.id === id ? { ...p, caption } : p)))}
          />
        {photosNotKept && <p className="text-xs text-ink-2">{j.draftPhotosNotKept}</p>}
        <label className="block">
          <span className="mb-1.5 block text-sm font-medium">
            {j.write} <span className="font-normal text-ink-3">{t.journal.optional}</span>
          </span>
          <AutoTextarea ref={bodyRef} className="field min-h-24 w-full" rows={3} maxLength={4000} value={body} onChange={(e) => setBody(e.target.value)} />
        </label>

        <FormSection title={j.aboutSection}>
          <label className="block">
            <span className="mb-1 block text-sm font-medium">{j.day}</span>
            <select className="field w-full" value={date} onChange={(e) => setDate(e.target.value)}>
              {data?.days.map((d) => (
                <option key={d.date} value={d.date}>
                  {fmtDay(d.date)} · {d.title}
                </option>
              )) ?? <option value={date}>{fmtDay(date)}</option>}
            </select>
          </label>
          <JournalItemPicker date={date} value={items} onChange={setItems} />
          {items.length === 0 && (
            <div role="group" aria-label={j.kindLabel}>
              <p className="mb-1.5 text-sm font-medium">{j.kindLabel}</p>
              <div className="flex flex-wrap gap-2">
                {JOURNAL_KINDS.map((k) => (
                  <button key={k} type="button" className={`chip press hit ${kind === k ? "border-ink bg-ink text-paper" : "border-line-strong bg-card text-ink-2 hover:border-ink-3"}`} aria-pressed={kind === k} onClick={() => setKind(kind === k ? null : k)}>
                    {j.kinds[k]}
                  </button>
                ))}
              </div>
            </div>
          )}
        </FormSection>

        <div className="border-t border-line pt-3">
          {askDiscard ? (
            <div className="flex flex-wrap items-center justify-end gap-2 text-sm text-ink-2">
              <span className="mr-auto">{j.discardDraftAsk}</span>
              <button ref={keepRef} type="button" className="btn btn-secondary btn-sm" onClick={() => setAskDiscard(false)}>
                {t.common.keepEditing}
              </button>
              <button type="button" className="btn btn-primary btn-sm" onClick={discardDraft}>
                {j.discardDraft}
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-ink-3">{j.savedAsYouWrite}</p>
              {hasContent && (
                <button ref={discardRef} type="button" className="btn btn-ghost btn-sm -mr-2" onClick={() => setAskDiscard(true)}>
                  {j.discardDraft}
                </button>
              )}
            </div>
          )}
        </div>
      </form>
    </Dialog>
  );
}

