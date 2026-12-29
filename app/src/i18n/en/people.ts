/** Messages from the people layer (lib/people.tsx): failed saves and the offline spend outbox. */
export const people = {
  /** friendlyError: a failed save, by what went wrong. */
  errors: {
    offline: "Couldn't save — check your connection and try again.",
    signedOut: "Couldn't save — your sign-in has run out. Tap Sign in at the top of the page.",
    preview: "Not saved — this is a read-only preview. Make changes in the live app.",
    archived: "Not saved — this trip is archived, so nothing in it can be changed.",
    forbidden: "Couldn't save — only the person who added it can change that.",
    gone: "Couldn't save — it's already gone. The page will refresh.",
    changed: "Couldn't save — someone changed it meanwhile. The page will refresh.",
    tooLate: "Too late to delete — the trip owner has already started on it.",
    rejected: "Couldn't save — something in it wasn't accepted. Try again.",
    server: "Couldn't save — the server had a hiccup. Try again in a minute.",
    busy: "Couldn't save — too many changes at once. Try again in a minute.",
    storage: "Not sent yet — this phone's storage stopped responding. Tap Try again; if it keeps failing, reload the app.",
    // fix-code (R10c): the server refused a write from an out-of-date copy of the app
    outdated: "Not saved — this copy of the app is out of date. Close it and open it again, then try once more.",
  },
  offlineSyncFailed: "A spend saved offline couldn't be synced. It's kept on this phone: open Spend to fix it, try again or discard it.",
  savedOffline: "Saved on this phone. It'll sync when you're back online.",
  saveOfflineFailed: "Couldn't save on this phone. Free some storage or reconnect, then try again.",
  offlineCopyFailed: "Couldn't update the offline copy. Free some storage and try again.",
  deletedOffline: "Deleted on this phone. It'll sync when you're back online.",
  deleteOfflineFailed: "Couldn't save this deletion on your phone. Free some storage or reconnect, then try again.",
  /** The server's reason is passed through as it comes. */
  uploadFailed: (reason: string) => `Couldn't add it: ${reason}.`,
  /** Success toasts with Undo for queued writes (lib/write-queue.ts). */
  done: {
    went: "Marked as went.",
    /** Went on a stop of today: family were told too (one Undo takes back both). */
    wentHere: "Marked as went. Family can see you're there.",
    skipped: "Marked as skipped.",
    undecided: "Back to not decided.",
    reordered: "New order saved for everyone.",
    orderReset: "Back to the plan's order.",
    voted: "Reaction saved.",
    voteCleared: "Reaction removed.",
  },
  // ---- fix-code (U10, R4, R5): the write queue's own words ----
  /** A change only kept on the phone (offline or signed out): never claim it reached anyone yet. */
  queuedWrite: "Saved on this phone. Sends when you're back online.",
  /** Writes a newer version of the app made that this version can't send yet. They stay on this phone. */
  needsUpdate: (n: number) => (n === 1 ? "1 change on this phone needs an app update before it can be sent. Reload the app to update it." : `${n} changes on this phone need an app update before they can be sent. Reload the app to update it.`),
  /** After Discard on that line: they leave this phone unsent (any change they showed is taken back). */
  needsUpdateDiscarded: "Discarded. Those changes won't be sent.",
  /** The status line's "couldn't be sent" list (lib/write-queue.ts parked writes). */
  parked: {
    count: (n: number) => (n === 1 ? "1 change couldn't be sent." : `${n} changes couldn't be sent.`),
    late: (n: number) => (n === 1 ? "This change was made offline and arrived too late." : `${n} changes were made offline and arrived too late.`),
    retry: "Retry",
    discard: "Discard",
    discarded: "Discarded. Those changes are undone on this phone.",
  },
};
