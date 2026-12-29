import { t } from "@/i18n";
import type { PeopleApi } from "@/lib/people";
import { dismissToast, toast } from "@/lib/toast";

let shown: number | undefined;

/**
 * Tells someone tapping a read-only control why nothing happens. `offline` is the
 * control's own offline copy; previews, archived trips and family members get theirs instead.
 * Replaces the previous explanation, so repeated taps don't stack toasts.
 */
export function explainReadOnly(people: Pick<PeopleApi, "connection" | "me">, offline: string) {
  const message = people.me?.preview ? t.explore.docs.previewReadOnly : people.me?.archived ? t.explore.docs.archivedReadOnly : people.connection === "online" && !people.me ? t.shell.familyReadOnly : offline;
  if (shown !== undefined) dismissToast(shown);
  shown = toast(message);
}
