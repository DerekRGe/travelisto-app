/**
 * The app's one journal composer, mounted once in the shell. Opened with openJournalComposer() (lib/journal-composer)
 * from the Journal page, a PhotoButton on a stop or Home, or a shared photo. Travelers only; nothing for anyone else.
 */
import { useCallback, useEffect, useState } from "react";
import { Composer } from "@/components/journal/Composer";
import { useJournal } from "@/lib/journal";
import { closeJournalComposer, consumeJournalComposerRequest, openJournalComposer, setJournalComposerAvailable, setJournalComposing, useJournalComposer } from "@/lib/journal-composer";
import { usePeople } from "@/lib/people";
import { tripReadOnly } from "@/shared/api";

export function JournalComposerHost() {
  const { isFamily, viewer, accountGeneration, connection, refresh } = usePeople();
  // No feed here: the shell mustn't keep the whole journal loading on every page.
  const journal = useJournal({ owner: viewer?.email, role: viewer?.role, generation: accountGeneration, canPost: !isFamily && !tripReadOnly(viewer), confirmed: connection === "online", onOwnerMismatch: refresh, feed: false });
  const { open, request } = useJournalComposer();
  // Bumped to remount the form: a refused post has just been placed in its draft (editRefused).
  const [draftKey, setDraftKey] = useState(0);
  const onOpen = useCallback(() => openJournalComposer(), []);
  useEffect(() => {
    setJournalComposerAvailable(journal.canCompose);
  }, [journal.canCompose]);
  useEffect(() => {
    const again = () => setDraftKey((k) => k + 1);
    window.addEventListener(RELOAD_DRAFT, again);
    return () => window.removeEventListener(RELOAD_DRAFT, again);
  }, []);
  useEffect(() => () => setJournalComposerAvailable(false), []);
  if (!journal.canCompose) return null;
  return (
    <Composer
      key={`${viewer?.email}|${accountGeneration}|${draftKey}`}
      open={open}
      onOpen={onOpen}
      onClose={closeJournalComposer}
      add={journal.add}
      loadDraft={journal.loadDraft}
      saveDraft={journal.saveDraft}
      dropDraft={journal.dropDraft}
      onContent={setJournalComposing}
      request={request}
      onRequestDone={consumeJournalComposerRequest}
    />
  );
}

const RELOAD_DRAFT = "journal:reload-draft";
/** A post was just put back into the saved draft: the form reads it again, then opens. */
export function reopenJournalDraft() {
  window.dispatchEvent(new Event(RELOAD_DRAFT));
  openJournalComposer();
}
