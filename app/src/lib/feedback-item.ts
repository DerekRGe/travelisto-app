/**
 * The item whose sheet is open, for the feedback form (roadmap U.7): a sheet says when it opens and closes, and the form reads it as it
 * opens. Only the item's id: never its name, notes or anything on the sheet. Sheets stack, so each is remembered and the top one is read.
 */
import { useEffect } from "react";

const open: { token: symbol; id: string }[] = [];

/** Call from a sheet with its item's id while it is open, and null when it is not. */
export function useOpenItemForFeedback(id: string | null | undefined): void {
  useEffect(() => {
    if (!id) return;
    const entry = { token: Symbol("sheet"), id };
    open.push(entry);
    return () => {
      const at = open.findIndex((e) => e.token === entry.token);
      if (at >= 0) open.splice(at, 1);
    };
  }, [id]);
}

/** The id of the item in the sheet on top, or undefined when no item sheet is open. */
export const openItemForFeedback = (): string | undefined => open.at(-1)?.id;
