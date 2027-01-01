/**
 * A photo someone took, for a place of the plan or for a stop typed into a day: made small on the phone and sent (./place-photo-upload.ts),
 * and its record put in the draft through the write queue, so the group sees it at once. `id`: the item's, or the stop's own
 * (src/shared/stop-edits.ts `ownStopId`).
 */
import { t } from "@/i18n";
import { tripToday } from "./dates";
import { usePeople } from "./people";
import { PhotoUnreadable, uploadedPhotoRow, uploadPlacePhoto } from "./place-photo-upload";
import { planWrite } from "./plan-writes";
import type { NewStopEdit } from "./stop-edit-writes";
import { toast } from "./toast";

/** Sends a photo and records it; says whether the record still waits on this phone. Throws where the photo could not be read or sent. */
export function useAddPhoto() {
  const people = usePeople();
  return async (id: string, picked: File): Promise<{ queued: boolean }> => {
    const by = people.viewer?.id;
    if (!by) throw new Error("not signed in");
    const file = await uploadPlacePhoto(picked);
    const { queued } = await people.write(planWrite, { op: { type: "put", coll: "images", key: id, row: uploadedPhotoRow(id, file, by, tripToday()) } });
    return { queued };
  };
}

/** What to say once a photo is added. */
export const photoAdded = ({ queued }: { queued: boolean }) => toast.success(queued ? t.people.queuedWrite : t.common.photoRequest.uploaded);

/**
 * The photo picked in a stop's form, sent once the form has closed. `saved`: the stop's own change, when there is one: a stop that was refused
 * gets no photo. The stop is kept whether its photo arrives or not, and a photo that does not says so.
 */
export function useStopPhoto() {
  const add = useAddPhoto();
  return async ({ id }: Pick<NewStopEdit, "id">, picked: File | undefined, saved?: Promise<boolean>): Promise<void> => {
    if (!picked || (saved && !(await saved))) return;
    try {
      photoAdded(await add(id, picked));
    } catch (e) {
      toast.error(e instanceof PhotoUnreadable ? t.common.photoRequest.unreadable : t.itinerary.edits.photoFailed);
    }
  };
}
