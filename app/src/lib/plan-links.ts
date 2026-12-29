/**
 * Where the edit screens are (roadmap 3.3): `/plan/edit`, a kind's list `/plan/edit/<kind>`, and a row `/plan/edit/<kind>/<key>`
 * (`new` for a row not made yet). A page's key is its path, an alias's is `id/alias`, so a key may hold slashes: each part is
 * escaped on its own and the parts are joined again.
 */
import { collectionOf, type CollectionId } from "./plan-fields";

export const EDITOR = "/plan/edit";

const part = (s: string) => s.split("/").map(encodeURIComponent).join("/");

/** The address of a kind's list, or of one row in it (`key` omitted: the list; `""`: a new row). */
export function editHref(coll: CollectionId, key?: string): string {
  if (key === undefined) return `${EDITOR}/${coll}`;
  return `${EDITOR}/${coll}/${key === "" ? "new" : part(key)}`;
}

export interface Where {
  coll: CollectionId;
  /** The row's key; `""` for a new row; undefined for the list. */
  key?: string;
}

/** The part of the address after `/plan/edit/`, as the router's splat gives it. Null when it names no kind. */
export function parseEditPath(splat: string | undefined): Where | null {
  const [first, ...rest] = (splat ?? "").split("/").filter((s, i) => i === 0 || s !== "");
  const c = first ? collectionOf(first) : undefined;
  if (!c) return null;
  if (rest.length === 0) return { coll: c.id };
  // The router has already decoded its splat.
  const key = rest.join("/");
  return { coll: c.id, key: key === "new" ? "" : key };
}

/** The edit address of an item shown anywhere in the app: its collection from its kind. */
export function itemEditHref(kind: string, id: string): string | null {
  const byKind: Record<string, CollectionId> = { destination: "destinations", hotel: "hotels", restaurant: "restaurants", shop: "shopping", experience: "experiences", transport: "transport", place: "places" };
  const coll = byKind[kind];
  return coll ? editHref(coll, id) : null;
}
