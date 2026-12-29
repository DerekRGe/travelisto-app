// @vitest-environment jsdom
/** The entry form: drafts (F23), linking several items, posting once, and closing without losing words. */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import type { JournalItem } from "@/shared/api";
import { Composer } from "./Composer";
import { tripSettings } from "@/shared/trip-settings";
import type { ContentMock, ContentResult, ItemIndexData, ItemsMock, PeopleData, PeopleMock } from "@/test/typed-mocks";

const duck: JournalItem = { id: "tk-duck", kind: "restaurant", name: "Duck" };
const show: JournalItem = { id: "tk-show", kind: "experience", name: "Cruise" };
const index: ItemIndexData = new Map([
  [duck.id, { id: duck.id, kind: duck.kind, name_en: duck.name, status: "chosen" }],
  [show.id, { id: show.id, kind: show.kind, name_en: show.name, status: "chosen" }],
]);

vi.mock("@/lib/content", () => ({ useContent: () => ({ data: undefined } satisfies ContentResult) } satisfies ContentMock));
vi.mock("@/lib/items", () => ({ useItemIndex: () => index } satisfies ItemsMock));
vi.mock("@/lib/people", () => ({ usePeople: () => ({} satisfies PeopleData) } satisfies PeopleMock));
// The sheet itself is tested in Dialog.test.tsx; here it just shows its content while open.
vi.mock("@/components/Dialog", () => ({
  Dialog: ({ open, children, footer, title }: { open: boolean; children: ReactNode; footer: ReactNode; title: ReactNode }) =>
    open ? (
      <div role="dialog" aria-label={String(title)}>
        {children}
        {footer}
      </div>
    ) : null,
}));
vi.mock("@/components/family/JournalItemPicker", () => ({
  JournalItemPicker: ({ value, onChange }: { value: JournalItem[]; onChange: (v: JournalItem[]) => void }) => (
    <div>
      <span data-testid="linked">{value.map((x) => x.id).join(",")}</span>
      <button type="button" onClick={() => onChange([...value, value.length ? show : duck])}>
        link one
      </button>
    </div>
  ),
}));
afterEach(cleanup);

const tick = (ms = 10) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const noDraft = () => Promise.resolve(null);

function setup(over: Partial<Parameters<typeof Composer>[0]> = {}, url = "/journal") {
  const props = {
    open: true,
    onOpen: vi.fn(),
    onClose: vi.fn(),
    add: vi.fn(async () => {}),
    loadDraft: noDraft,
    saveDraft: vi.fn(async () => {}),
    dropDraft: vi.fn(async () => {}),
    onContent: () => {},
    ...over,
  } as Parameters<typeof Composer>[0];
  const view = render(
    <MemoryRouter initialEntries={[url]}>
      <Composer {...props} />
    </MemoryRouter>,
  );
  return { props, view };
}

it("doesn't save over a draft it couldn't read, and posting keeps it", async () => {
  const { props } = setup({ loadDraft: () => Promise.reject(new Error("storage")) });
  await tick();
  expect(screen.getByText(/saved draft couldn't be read/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText(/^What happened\?/), { target: { value: "new words" } });
  await tick(500);
  expect(props.saveDraft).not.toHaveBeenCalled();
  expect(props.dropDraft).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Post" }));
  await tick();
  expect(props.add).toHaveBeenCalledWith(expect.objectContaining({ body: "new words" }), [], { keepDraft: true });
});

it("Journal about this opens the form with the item linked and its day, added to a draft already under way", async () => {
  const loadDraft = () => Promise.resolve({ owner: "x", draft: { trip_date: "2027-02-09", kind: null, item: duck, body: "Dinner first", travelers_only: false }, photos: [], saved_at: "" });
  const { props, view } = setup({ open: false, loadDraft }, "/journal?item=tk-show&date=2027-02-10");
  await tick();
  expect(props.onOpen).toHaveBeenCalled();
  view.rerender(
    <MemoryRouter>
      <Composer {...props} open />
    </MemoryRouter>,
  );
  expect(screen.getByTestId("linked").textContent).toBe("tk-duck,tk-show");
  expect((screen.getByLabelText(/^What happened\?/) as HTMLTextAreaElement).value).toBe("Dinner first");
  expect((screen.getByLabelText(`Trip day (${tripSettings().country} date)`) as HTMLSelectElement).value).toBe("2027-02-10");
});

it("posts several linked items in order, files it under the first item's kind, and closes", async () => {
  const { props } = setup();
  await tick();
  fireEvent.change(screen.getByLabelText(/^What happened\?/), { target: { value: "Duck, then acrobats" } });
  fireEvent.click(screen.getByRole("button", { name: "link one" }));
  fireEvent.click(screen.getByRole("button", { name: "link one" }));
  const post = screen.getByRole("button", { name: "Post" });
  // A double tap posts once.
  fireEvent.click(post);
  fireEvent.click(post);
  await tick();
  expect(props.add).toHaveBeenCalledTimes(1);
  expect(props.add).toHaveBeenCalledWith(expect.objectContaining({ items: [duck, show], kind: "food", body: "Duck, then acrobats" }), [], { keepDraft: false });
  expect(props.onClose).toHaveBeenCalled();
});

it("keeps what was written when the sheet closes and opens again", async () => {
  const { props, view } = setup();
  await tick();
  fireEvent.change(screen.getByLabelText(/^What happened\?/), { target: { value: "half a thought" } });
  view.rerender(
    <MemoryRouter>
      <Composer {...props} open={false} />
    </MemoryRouter>,
  );
  expect(screen.queryByLabelText(/^What happened\?/)).toBeNull();
  view.rerender(
    <MemoryRouter>
      <Composer {...props} open />
    </MemoryRouter>,
  );
  expect((screen.getByLabelText(/^What happened\?/) as HTMLTextAreaElement).value).toBe("half a thought");
});

it("restores a draft saved before posts could link several items", async () => {
  const loadDraft = () => Promise.resolve({ owner: "x", draft: { trip_date: "2027-02-09", kind: null, item: duck, body: "Old draft", travelers_only: false }, photos: [], saved_at: "" });
  setup({ loadDraft });
  await tick();
  expect(screen.getByTestId("linked").textContent).toBe("tk-duck");
  expect(screen.getByText("Picked up where you left off.")).toBeTruthy();
});

it("says plainly who will see the post", async () => {
  setup();
  await tick();
  expect(screen.getByText(/Family will see this post\./)).toBeTruthy();
  fireEvent.click(screen.getByRole("checkbox", { name: /Just the travelers/ }));
  expect(screen.getByText("Only the travelers will see this post.")).toBeTruthy();
});

it("leads with Add photos and can post photos only, with no words", async () => {
  const { props } = setup();
  await tick();
  const postButton = screen.getByRole("button", { name: "Post" }) as HTMLButtonElement;
  expect(postButton.disabled).toBe(true);
  expect(screen.getByText("Add a photo or a few words to post.")).toBeTruthy();
  // The photo tile comes before the words.
  const tile = screen.getByText("Add photos");
  const words = screen.getByLabelText(/^What happened\?/);
  expect(tile.compareDocumentPosition(words) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const input = document.querySelector<HTMLInputElement>("[data-journal-add-photos] input[type=file]")!;
  fireEvent.change(input, { target: { files: [new File(["jpeg"], "duck.jpg", { type: "image/jpeg" })] } });
  await tick();
  expect(postButton.disabled).toBe(false);
  fireEvent.click(postButton);
  await tick();
  expect(props.add).toHaveBeenCalledWith(expect.objectContaining({ body: "", lang: "en" }), [expect.objectContaining({ name: "duck.jpg" })], { keepDraft: false });
});

it("a Photo button's request links the stop, picks its day and adds the photos", async () => {
  const onRequestDone = vi.fn();
  const files = [new File(["jpeg"], "a.jpg", { type: "image/jpeg" })];
  setup({ request: { seq: 7, date: "2027-02-10", itemId: "tk-show", files }, onRequestDone });
  await tick();
  expect(screen.getByTestId("linked").textContent).toBe("tk-show");
  expect((screen.getByLabelText(`Trip day (${tripSettings().country} date)`) as HTMLSelectElement).value).toBe("2027-02-10");
  expect(screen.getByRole("button", { name: "Remove a.jpg" })).toBeTruthy();
  expect(onRequestDone).toHaveBeenCalledWith(7);
});

it("after posting, the emptied form doesn't save over a draft put back since (Edit on a refused post)", async () => {
  const { props } = setup();
  await tick();
  fireEvent.change(screen.getByLabelText(/^What happened\?/), { target: { value: "posted words" } });
  await tick(500);
  vi.mocked(props.saveDraft).mockClear();
  fireEvent.click(screen.getByRole("button", { name: "Post" }));
  await tick();
  expect(props.add).toHaveBeenCalledTimes(1);
  await tick(500);
  expect(props.dropDraft).not.toHaveBeenCalled();
  expect(props.saveDraft).not.toHaveBeenCalled();
  // New words after that are saved as usual.
  fireEvent.change(screen.getByLabelText(/^What happened\?/), { target: { value: "the next one" } });
  await tick(500);
  expect(props.saveDraft).toHaveBeenCalledWith(expect.objectContaining({ body: "the next one" }), []);
});
