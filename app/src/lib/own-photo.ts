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

/** Sends a photo and records it; throws where it could not be read or sent. */
export function useAddPhoto() {
  const people = usePeople();
  return async (id: string, picked: File) => {
    const by = people.viewer?.id;
    if (!by) throw new Error("not signed in");
    const file = await uploadPlacePhoto(picked);
    await people.write(planWrite, { op: { type: "put", coll: "images", key: id, row: uploadedPhotoRow(id, file, by, tripToday()) } });
  };
}

/** The photo picked in a stop's form, sent once the form has closed: the stop itself is saved whether the photo arrives or not, and a photo that does not says so. */
export function useStopPhoto() {
  const add = useAddPhoto();
  return (stop: Pick<NewStopEdit, "id">, picked: File | undefined) => {
    if (!picked) return;
    const { id } = stop;
    void add(id, picked).then(
      () => toast.success(t.common.photoRequest.uploaded),
      (e) => toast.error(e instanceof PhotoUnreadable ? t.common.photoRequest.unreadable : t.itinerary.edits.photoFailed),
    );
  };
}
