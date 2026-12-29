import { expect, it } from "vitest";
import { deleteNote } from "./notes";

it("refuses to delete another person's note", () => {
  const notes = new Map([["n1", { id: "n1", owner: "ada", text: "packing" }]]);
  const res = deleteNote(notes, "n1", "ben");
  expect(res.status).not.toBe(200);
});
