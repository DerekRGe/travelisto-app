// @vitest-environment jsdom
/** Roadmap G.10: where no assistant runs, a trip owner closes an idea and marks a forwarded email as dealt with. Nobody else is offered it. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Lang, t, useLang } from "@/i18n";
import type { BacklogItem, InboundEmail, TriageStatus } from "@/shared/api";
import { installFixtureSettings } from "@/test/trip-settings";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

const state = vi.hoisted(() => ({ people: {} as PeopleData }));
vi.mock("@/lib/people", () => ({ useOptionalPeople: () => state.people, usePeople: () => state.people } satisfies PeopleMock));
vi.mock("@/lib/clock", () => ({ useNow: () => Date.parse("2026-12-20T10:00:00Z"), onClock: () => () => {}, onWake: () => () => {} }));
vi.mock("@/components/Avatar", () => ({ Avatar: () => null }));
vi.mock("./Tickets", () => ({ FileRow: () => null }));

import { emailDoneWrite } from "@/lib/people-writes";
import { FinishIdea } from "./FinishIdea";
import { ForwardedEmailList, ForwardStrip } from "./ForwardedEmails";

installFixtureSettings();
const email: InboundEmail = { id: "em-1", user: "Blair", subject: "Your stay", attachments: [], received_at: "2026-12-20T09:00:00.000Z", synced_at: null };
const idea = (over: Partial<BacklogItem> = {}): BacklogItem => ({ id: "bl-1", type: "idea", title: "Tea house", created_by: "Blair", created_at: "2026-11-24T00:00:00Z", updated_at: "2026-11-25T00:00:00Z", status: "new", ...over });
const updateBacklog = vi.fn(async () => idea());
const write = vi.fn(async () => ({ queued: false }));

interface Who {
  admin?: boolean;
  readOnly?: boolean;
  byHand?: boolean;
  on?: boolean;
  emails?: InboundEmail[];
}
const as = ({ admin = true, readOnly = false, byHand = true, on = true, emails = [email] }: Who = {}) => {
  state.people = {
    isFamily: false,
    readOnly,
    online: true,
    emails,
    attachments: [],
    viewer: { id: "u-1", name: "Alex", admin, switches: { "finish-by-hand": on } },
    updateBacklog,
    write: write as never,
    state: { triage: { by_hand: byHand, bookings_email: "trip@example.org", files_enabled: true } as TriageStatus },
  } as PeopleData;
};
const show = (node: React.ReactNode) => render(<MemoryRouter>{node}</MemoryRouter>);
const button = (name: string) => screen.queryByRole("button", { name });
const inLanguage = (lang: Lang) => {
  function Set() {
    useLang().setLang(lang);
    return null;
  }
  render(<Set />);
  cleanup();
};

beforeEach(() => {
  updateBacklog.mockClear();
  write.mockClear();
});
afterEach(() => {
  cleanup();
  inLanguage("en");
});

const NOBODY: [string, Who][] = [
  ["a traveler", { admin: false }],
  ["someone who cannot write", { readOnly: true }],
  ["an owner where an assistant runs", { byHand: false }],
  ["an owner before the switch is on", { on: false }],
];

describe("closing an idea by hand", () => {
  it.each<BacklogItem["status"]>(["new", "triaging", "question", "needs-owner"])("is offered to a trip owner on a %s idea", (status) => {
    as();
    show(<FinishIdea item={idea({ status })} />);
    expect(button("It's in the plan")).not.toBeNull();
    expect(button("Not this time")).not.toBeNull();
  });

  it.each<BacklogItem["status"]>(["in-changeset", "accepted", "done", "declined"])("is not offered on a %s idea", (status) => {
    as();
    expect(show(<FinishIdea item={idea({ status })} />).container.textContent).toBe("");
  });

  it.each(NOBODY)("shows nothing to %s", (_who, who) => {
    as(who);
    expect(show(<FinishIdea item={idea()} />).container.textContent).toBe("");
  });

  it("marks it in the plan, and clears a question that is now settled", () => {
    as();
    show(<FinishIdea item={idea()} />);
    fireEvent.click(button("It's in the plan")!);
    expect(updateBacklog).toHaveBeenLastCalledWith("bl-1", { status: "done", seen: { status: "new", resolution_note: "" } }, { toast: t.byHand.finish.inPlanDone });
    cleanup();
    show(<FinishIdea item={idea({ status: "question", resolution_note: "Which day?" })} />);
    fireEvent.click(button("It's in the plan")!);
    expect(updateBacklog).toHaveBeenLastCalledWith("bl-1", { status: "done", resolution_note: "", seen: { status: "question", resolution_note: "Which day?" } }, { toast: t.byHand.finish.inPlanDone });
  });

  it("turns it down only with a reason", () => {
    as();
    show(<FinishIdea item={idea()} />);
    fireEvent.click(button("Not this time")!);
    const field = screen.getByLabelText("Why not this time?");
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: "   " } });
    fireEvent.submit(field.closest("form")!);
    expect((button("Not this time") as HTMLButtonElement).disabled).toBe(true);
    expect(updateBacklog).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: " Closed that week " } });
    fireEvent.click(button("Not this time")!);
    expect(updateBacklog).toHaveBeenCalledWith("bl-1", { status: "declined", resolution_note: "Closed that week", seen: { status: "new", resolution_note: "" } }, { toast: t.byHand.finish.declinedDone });
  });

  it("comes back as its two buttons after an Undo", () => {
    as();
    const view = (status: BacklogItem["status"]) => (
      <MemoryRouter>
        <FinishIdea item={idea({ status })} />
      </MemoryRouter>
    );
    const { rerender } = render(view("new"));
    fireEvent.click(button("Not this time")!);
    fireEvent.change(screen.getByLabelText("Why not this time?"), { target: { value: "Too far" } });
    fireEvent.click(button("Not this time")!);
    rerender(view("declined"));
    rerender(view("new"));
    expect(button("It's in the plan")).not.toBeNull();
    expect(screen.queryByLabelText("Why not this time?")).toBeNull();
  });

  it("speaks Spanish", () => {
    inLanguage("es-MX");
    as();
    show(<FinishIdea item={idea()} />);
    fireEvent.click(button("Esta vez no")!);
    expect(screen.getByLabelText("¿Por qué no esta vez?")).not.toBeNull();
  });
});

describe("being done with a forwarded email", () => {
  it("is one button for a trip owner, which sends the write", () => {
    as();
    show(<ForwardedEmailList />);
    fireEvent.click(button("Done with this")!);
    expect(write).toHaveBeenCalledWith(emailDoneWrite, { id: "em-1" }, { toast: t.byHand.finish.emailDone });
  });

  it.each(NOBODY)("is not offered to %s", (_who, who) => {
    as(who);
    show(<ForwardedEmailList />);
    expect(screen.getByText("Your stay")).not.toBeNull();
    expect(button("Done with this")).toBeNull();
  });

  it.each<[Lang, string]>([["en", "Dealt with"], ["es-MX", "Atendido"]])("shows a done one in the reader's language (%s) and no longer counts it", (lang, words) => {
    inLanguage(lang);
    as();
    const done = emailDoneWrite.def.apply({ emails: [email] } as never, { id: "em-1" }, { user: "Alex" }).emails;
    as({ emails: done });
    show(
      <>
        <ForwardStrip onShowEmails={() => {}} />
        <ForwardedEmailList />
      </>,
    );
    expect(screen.getByText(words)).not.toBeNull();
    expect(screen.queryByText(t.byHand.forward.kept(1))).toBeNull();
    expect(screen.queryByRole("button", { name: t.byHand.finish.email })).toBeNull();
  });

  it.each<[Lang, string]>([["en", "Dealt with"], ["es-MX", "Atendido"]])("stays dealt with once the assistant is turned back on (%s)", (lang, words) => {
    inLanguage(lang);
    as({ byHand: false, emails: [{ ...email, synced_at: "2026-12-20T09:30:00.000Z", finished_by_hand: 1 }] });
    show(<ForwardedEmailList />);
    expect(screen.getByText(words)).not.toBeNull();
  });

  it.each([true, false])("says logged of an old one with neither a result nor the mark (by hand: %s)", (byHand) => {
    as({ byHand, emails: [{ ...email, synced_at: "2026-12-20T09:30:00.000Z" }] });
    show(<ForwardedEmailList />);
    expect(screen.getByText("Logged")).not.toBeNull();
  });

  it.each<[Lang, string]>([["en", "Logged"], ["es-MX", "Registrado"]])("is not what an email says where an assistant runs (%s)", (lang, words) => {
    inLanguage(lang);
    as({ byHand: false, emails: [{ ...email, synced_at: "2026-12-20T09:30:00.000Z" }] });
    show(<ForwardedEmailList />);
    expect(screen.getByText(words)).not.toBeNull();
    expect(screen.queryByText(t.byHand.finish.dealt)).toBeNull();
  });
});
