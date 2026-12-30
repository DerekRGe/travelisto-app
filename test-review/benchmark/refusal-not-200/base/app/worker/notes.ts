type Note = { id: string; owner: string; text: string };

/** Only the owner may delete a note. */
export function deleteNote(notes: Map<string, Note>, id: string, caller: string): Response {
  const note = notes.get(id);
  if (note?.owner !== caller) return new Response("forbidden", { status: 403 });
  notes.delete(id);
  return new Response(null, { status: 200 });
}
