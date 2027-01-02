import { Camera, ImagePlus, RefreshCw } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { t } from "@/i18n";
import type { Photo as PhotoInfo } from "@/lib/images";
import { noAssistant } from "@/lib/assistant";
import { usePeople } from "@/lib/people";
import { cancelPhotoRequestWrite, requestPhotoWrite, tempPhotoRequest } from "@/lib/photo-request-writes";
import { photoAdded, useAddPhoto } from "@/lib/own-photo";
import { PhotoUnreadable } from "@/lib/place-photo-upload";
import { cleanPhotoReason, openPhotoRequest, PHOTO_REQUEST_REASON_MAX, PHOTO_REQUEST_TIMED_OUT_NOTE, photoRequestAnswer } from "@/shared/photo-requests";
import { Dialog, DialogCancel } from "./Dialog";
import { hasCredit, Photo, PhotoCredit } from "./Photo";

/**
 * A place's big photo on its sheet, with its credit under it (src/components/Photo.tsx), and a tap that opens a small dialog:
 * the credit and the source, and for a traveler or an owner "Request a new photo" with an optional short reason
 * (src/shared/photo-requests.ts). The routine answers on its next run. A follower, a preview and "View as family" get the credit only.
 * With no photo yet, a traveler gets "Request a photo" the same way when the item is one that shows a photo (`wanted`).
 * In the same dialog a traveler or owner can add a photo they took themselves (roadmap O.9): the phone makes its sizes and sends them
 * (lib/place-photo-upload.ts), and its record, theirs and dated, goes into the draft through the write queue; the group sees it at once.
 * A logo is not a photo of the place: it has its credit and nothing to ask for.
 *
 *   <PlacePhoto itemId={item.id} name={item.name_en} photo={useImage(item.id)} wanted={itemWantsPhoto(kind, item)} />
 */
export function PlacePhoto({
  itemId,
  name,
  photo,
  wanted = true,
  noRequest = false,
  uploadTo,
  onOpenChange,
}: {
  itemId: string | undefined;
  name: string;
  photo?: PhotoInfo;
  wanted?: boolean;
  /** No new request: the stop shows a photo of its own, or the routine has no place to look for. One already open still shows, and can be cancelled. */
  noRequest?: boolean;
  /** Where a photo of one's own is kept, when that is not the item a photo is asked for: a typed stop with a pin keeps its own. */
  uploadTo?: string;
  /** Told when its dialog opens and closes, so a sheet under it can leave its own keys alone meanwhile. */
  onOpenChange?: (open: boolean) => void;
}) {
  const people = usePeople();
  const w = t.common.photoRequest;
  const alone = noAssistant(people.state?.triage);
  const byHand = alone || noRequest;
  const addPhoto = useAddPhoto();
  const [open, setOpen] = useState(false);
  // What the dialog was opened about: the request names this item and photo, even if the sheet's photo changes while it is open.
  const [about, setAbout] = useState<{ itemId: string | undefined; to?: string; file: string | undefined }>({ itemId: undefined, file: undefined });
  const [reason, setReason] = useState("");
  const reasonId = useId();
  const uploadId = useId();
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const badgeId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const told = useRef(onOpenChange);
  told.current = onOpenChange;
  useEffect(() => {
    told.current?.(open);
  }, [open]);
  useEffect(() => () => told.current?.(false), []);
  const isPhoto = !!photo && photo.kind !== "logo";
  const mayAsk = !!itemId && people.isTraveler && !people.readOnly && (photo ? isPhoto : wanted);
  const requests = mayAsk ? people.state?.photo_requests : undefined;
  const request = itemId ? openPhotoRequest(requests, itemId) : undefined;
  const answer = itemId && !noRequest ? photoRequestAnswer(requests, itemId, photo?.file) : undefined;
  const credited = hasCredit(photo);

  if (!photo && !mayAsk) return null;

  const me = people.viewer;
  const mine = !!request && people.isMe(request.requested_by, request.requested_by_name);
  const mayCancel = !!request && (mine || !!me?.admin);
  const show = () => {
    setAbout({ itemId, to: uploadTo ?? itemId, file: photo?.file });
    setOpen(true);
  };
  const close = () => {
    setOpen(false);
    setReason("");
    setUploadError(null);
    // Back to the photo (or the button) that opened it.
    setTimeout(() => {
      if (trigger.current?.isConnected) trigger.current.focus();
    }, 0);
  };
  const send = () => {
    if (!about.itemId || !me) return;
    const text = cleanPhotoReason(reason).slice(0, PHOTO_REQUEST_REASON_MAX);
    const input = { item_id: about.itemId, ...(text ? { reason: text } : {}), ...(about.file ? { file: about.file } : {}) };
    void people.write(requestPhotoWrite, { input, temp: tempPhotoRequest(input, { id: me.id ?? "", name: me.name }) }, { toast: w.sent }).catch(() => {});
    close();
  };
  const cancel = () => {
    if (!request) return;
    void people.write(cancelPhotoRequestWrite, { id: request.id }, { toast: w.cancelled }).catch(() => {});
    close();
  };

  /** A photo the person took: its sizes are sent now (it needs a connection), its record through the queue. */
  const upload = async (picked: File | undefined) => {
    if (!picked || !about.to || !me?.id || uploading) return;
    setUploading(true);
    setUploadError(null);
    try {
      photoAdded(await addPhoto(about.to, picked));
      close();
    } catch (e) {
      setUploadError(e instanceof PhotoUnreadable ? w.unreadable : w.uploadFailed);
    } finally {
      setUploading(false);
    }
  };

  const requestedWords = photo ? w.requested : w.requestedFirst;
  const tappable = mayAsk || credited;
  const picture = photo && <Photo photo={photo} size="full" alt={t.itinerary.day.photoOf(name)} className="aspect-[16/10] w-full rounded-2xl" />;

  return (
    <figure>
      {photo ? (
        <div className="relative">
          {tappable ? (
            <button ref={trigger} type="button" onClick={show} aria-haspopup="dialog" aria-label={w.open(name)} aria-describedby={request ? badgeId : undefined} className="block w-full cursor-pointer rounded-2xl text-left">
              {picture}
            </button>
          ) : (
            picture
          )}
          {request && (
            <span id={badgeId} className="pointer-events-none absolute bottom-2 left-2 inline-flex max-w-[calc(100%-1rem)] items-center gap-1.5 rounded-full bg-black/60 px-2.5 py-1 text-xs font-medium text-white">
              <RefreshCw size={12} aria-hidden /> {requestedWords}
            </span>
          )}
        </div>
      ) : (
        <button ref={trigger} type="button" onClick={show} aria-haspopup="dialog" className="btn btn-ghost -ml-2 min-h-11 gap-1.5 px-2 text-sm text-ink-2">
          {request ? <RefreshCw size={16} aria-hidden /> : <ImagePlus size={16} aria-hidden />}
          {request ? requestedWords : byHand ? w.upload : w.requestFirst}
        </button>
      )}
      {photo && <PhotoCredit photo={photo} className="mt-1" />}
      {tappable &&
        createPortal(
          <Dialog
            open={open}
            onClose={close}
            title={photo ? w.title : byHand ? w.upload : w.requestFirst}
            dirty={reason.trim() !== ""}
            footer={
              mayAsk && !request && !byHand ? (
                <>
                  <DialogCancel />
                  <button type="button" onClick={send} className="btn btn-primary">
                    {w.send}
                  </button>
                </>
              ) : undefined
            }
          >
            <div className="flex flex-col gap-4">
              {photo && (
                <section aria-label={t.common.photoCredits(1)}>
                  {credited ? <PhotoCredit photo={photo} className="text-sm" /> : <p className="text-sm text-ink-3">{w.noCredit}</p>}
                  {photo.source_url && (
                    <p className="mt-1 text-sm">
                      <a href={photo.source_url} target="_blank" rel="noreferrer" className="hit underline underline-offset-2">
                        {w.source}
                      </a>
                    </p>
                  )}
                </section>
              )}
              {mayAsk && request && (
                <section className="rounded-xl bg-sunken p-3 text-sm" role="status">
                  <p className="font-medium text-ink">{requestedWords}</p>
                  <p className="mt-1 text-ink-2">
                    {mine ? w.byYou : w.by(request.requested_by_name)}
                    {request.reason && ` ${w.reasonGiven(request.reason)}`}
                  </p>
                  <p className="mt-1 text-ink-3">{alone ? t.byHand.photo : w.nextRun}</p>
                  {mayCancel && (
                    <button type="button" onClick={cancel} className="btn btn-ghost mt-2 -ml-2 min-h-11 px-2">
                      {w.cancel}
                    </button>
                  )}
                </section>
              )}
              {mayAsk && !request && answer && (
                <p className="rounded-xl bg-sunken p-3 text-sm text-ink-2" role="status">
                  {answer.status === "kept" ? (answer.note === PHOTO_REQUEST_TIMED_OUT_NOTE ? w.keptTimedOut : answer.note ? w.keptWith(answer.note) : w.kept) : w.replaced}
                </p>
              )}
              {mayAsk && (
                <section>
                  <h3 className="text-sm font-semibold text-ink">{w.upload}</h3>
                  <p className="mt-1 text-sm text-ink-3">{w.uploadHint}</p>
                  <input
                    id={uploadId}
                    type="file"
                    accept="image/*"
                    className="sr-only"
                    disabled={uploading}
                    onChange={(e) => {
                      const input = e.currentTarget;
                      void upload(input.files?.[0]).finally(() => (input.value = ""));
                    }}
                  />
                  <label htmlFor={uploadId} aria-disabled={uploading || undefined} className="btn btn-secondary mt-3 min-h-11 cursor-pointer gap-1.5">
                    <Camera size={16} aria-hidden /> {uploading ? w.uploading : w.upload}
                  </label>
                  {uploadError && (
                    <p role="alert" className="mt-2 text-sm problem">
                      {uploadError}
                    </p>
                  )}
                </section>
              )}
              {mayAsk && !request && !byHand && (
                <section>
                  <h3 className="text-sm font-semibold text-ink">{photo ? w.request : w.requestFirst}</h3>
                  <p className="mt-1 text-sm text-ink-3">{w.nextRun}</p>
                  <label className="label mt-3" htmlFor={reasonId}>
                    {photo ? w.reasonLabel : w.reasonLabelFirst}
                  </label>
                  <input id={reasonId} className="field" type="text" value={reason} maxLength={PHOTO_REQUEST_REASON_MAX} onChange={(e) => setReason(e.target.value)} placeholder={photo ? w.reasonHint : undefined} autoComplete="off" />
                </section>
              )}
            </div>
          </Dialog>,
          document.body,
        )}
    </figure>
  );
}
