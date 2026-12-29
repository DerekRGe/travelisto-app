/**
 * "Add your photos" on another traveler's entry (post-trip B4: shared entries). Each photo shows on that entry with
 * the adder's name; only they or the entry's author can take it off again. The photos wait and send like a post's.
 */
import { ImagePlus } from "lucide-react";
import { useId, useState } from "react";
import { Dialog } from "@/components/Dialog";
import { t } from "@/i18n";
import { type ComposedPhoto, shrinkPhoto, useJournal } from "@/lib/journal";
import { usePeople } from "@/lib/people";
import { toast } from "@/lib/toast";
import { JOURNAL_PHOTOS_PER_POST, type JournalPost } from "@/shared/api";
import { PhotoTiles } from "./Composer";
import { tripReadOnly } from "@/shared/api";

export function AddYourPhotos({ post }: { post: JournalPost }) {
  const { isFamily, viewer, accountGeneration, connection, refresh } = usePeople();
  const journal = useJournal({ owner: viewer?.email, role: viewer?.role, generation: accountGeneration, canPost: !isFamily && !tripReadOnly(viewer), confirmed: connection === "online", onOwnerMismatch: refresh, feed: false });
  const [open, setOpen] = useState(false);
  const [photos, setPhotos] = useState<ComposedPhoto[]>([]);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const formId = useId();
  const j = t.journal;
  // Each person has their own share of a shared entry; what they've already added counts against it.
  const room = JOURNAL_PHOTOS_PER_POST - (post.removable?.length ?? 0);
  if (!journal.canCompose || post.mine || room <= 0) return null;

  const addFiles = async (files: File[]) => {
    setAdding(true);
    let failed = false;
    for (const file of files) {
      try {
        const blob = await shrinkPhoto(file);
        setPhotos((prev) => (prev.length < room ? [...prev, { id: `pick-${crypto.randomUUID()}`, blob, name: file.name }] : prev));
      } catch {
        failed = true;
      }
    }
    setAdding(false);
    if (failed) toast.error(t.family.journal.photoFailed);
  };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!photos.length || busy || adding) return;
    setBusy(true);
    try {
      await journal.addPhotosTo(post, photos);
      setPhotos([]);
      setOpen(false);
      toast.success(j.photosQueued);
    } catch {
      toast.error(t.family.journal.saveFailed);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button type="button" className="btn btn-ghost btn-sm hit" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <ImagePlus size={15} aria-hidden /> {j.addYourPhotos}
      </button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title={j.addYourPhotosTo(post.author)}
        footer={
          <button type="submit" form={formId} className="btn btn-primary w-full" disabled={!photos.length || busy || adding}>
            {j.addPhotosSubmit(photos.length || 1)}
          </button>
        }
      >
        <form id={formId} onSubmit={submit} className="space-y-3">
          <p className="text-sm text-ink-2">{j.addYourPhotosBody}</p>
          <PhotoTiles
            photos={photos}
            adding={adding}
            max={room}
            onAdd={(files) => void addFiles(files)}
            onRemove={(id) => setPhotos((prev) => prev.filter((p) => p.id !== id))}
            onCaption={(id, caption) => setPhotos((prev) => prev.map((p) => (p.id === id ? { ...p, caption } : p)))}
          />
        </form>
      </Dialog>
    </>
  );
}
