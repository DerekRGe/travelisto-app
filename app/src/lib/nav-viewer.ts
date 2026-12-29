/**
 * Whoever is looking, as navigation needs to know them (app/nav.ts `NavViewer`, `canOpen`). One reading of the signed-in
 * person for the sidebar, the tabs, the hubs, More, search and Settings' list, so they all offer the same destinations.
 *
 *   const viewer = useNavViewer();
 *   SEARCH_NAV_ITEMS.filter((i) => canOpen(i, viewer, mode))
 *
 * An owner is someone /api/me has said is one: while it is still loading, or offline with nobody remembered, nobody is, so
 * an owner's row never shows and then goes. A traveler previewing the family view is family here (lib/people.tsx asPreview).
 */
import { useMemo } from "react";
import type { NavViewer } from "@/app/nav";
import { tripReadOnly } from "@/shared/api";
import { useOptionalPeople } from "./people";

export function useNavViewer(): NavViewer {
  const people = useOptionalPeople();
  const isFamily = people?.isFamily ?? false;
  const isOwner = !isFamily && !!people?.me?.admin;
  const viewer = people?.viewer;
  const readOnly = tripReadOnly(viewer);
  const noNotifications = !viewer || readOnly;
  return useMemo(() => ({ isFamily, isOwner, readOnly, noNotifications }), [isFamily, isOwner, readOnly, noNotifications]);
}
