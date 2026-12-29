/**
 * "Is this me?" (roadmap 2.2). A person is their account id; the name on screen can change (a rename) and can even be taken by someone
 * else. So the app compares IDS wherever both sides have one, and falls back to the display name only for a row that carries no id:
 * a copy cached or a write queued on this phone before the server sent ids.
 *
 *   isMe(people.me, c.user_id, c.user)        // a comment: its id, and its name for an old row
 *
 * A row WITH an id never matches by name: another member who now has the viewer's old name is not the viewer.
 */
export interface Who {
  id?: string | null;
  name?: string | null;
}

/** Whether (`id`, `name`) is `me`: ids when both are known, the name only when the row has no id (or `me` has none yet). */
export function isMe(me: Who | null | undefined, id?: string | null, name?: string | null): boolean {
  if (!me) return false;
  if (id && me.id) return id === me.id;
  return !!name && !!me.name && name === me.name;
}
