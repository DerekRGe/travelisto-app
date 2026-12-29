import type { Flow } from "../flow";
import { ack, centre, DAYS, ideaId, open, openAddSheet, openOptions, publish } from "./helpers";

const TITLE = "Breakfast at the harbour fish market";
const ITEM = "gd-harbour-fish-market";

export const addIdea: Flow = {
  id: "add-idea",
  title: "Adding an idea",
  summary: "A traveler pastes a link or writes a few words. The group sees it at once; the routine reads it on its next run and puts it into the plan or asks a question.",
  who: "A traveler, while planning",
  steps: [
    {
      id: "open-add",
      lane: "person",
      label: "Taps Add",
      words: "From any page, a traveler taps the round Add button (the Add button in the sidebar on a laptop). The sheet offers what fits the phase of the trip: while planning, a link or idea, a place for Explore, an event on a day, a spend and a photo.",
      as: "traveler",
      day: DAYS.planning,
      screenshot: true,
      caption: "The Add sheet while planning",
      action: async ({ page }) => {
        await open(page, "/");
        await openAddSheet(page);
      },
    },
    {
      id: "write-it",
      lane: "person",
      label: "Pastes a link or writes words",
      words: "They choose Link or idea and paste a link (a TikTok, an Instagram post, a web page) or describe the idea in their own words. A pasted link shows what it points to before it is sent.",
      screenshot: true,
      caption: "The idea composer, filled in",
      action: async ({ page }) => {
        await page.getByRole("dialog", { name: "Add" }).getByRole("button", { name: /Link or idea/ }).click();
        const composer = page.getByRole("dialog", { name: "Add an idea" });
        await composer.getByLabel("Paste a link or describe an idea").fill(TITLE);
      },
    },
    {
      id: "saved",
      lane: "app",
      label: "Saves it for the group",
      words: "The app saves the idea at once and the whole group sees it in Ideas, marked as waiting for an answer. On a phone with no signal it is kept on the phone and sent when the signal returns.",
      screenshot: true,
      caption: "Ideas, with the new idea under Yours",
      action: async ({ page }) => {
        await page.getByRole("dialog", { name: "Add an idea" }).getByRole("button", { name: "Add", exact: true }).click();
        await page.getByText(/^Added\./).waitFor();
        await open(page, "/backlog");
        await centre(page.getByText(TITLE).first());
      },
    },
    {
      id: "routine-reads",
      lane: "routine",
      label: "Reads the idea, researches it",
      words: "The routine wakes on a timer, claims the trip and reads what is new. For this idea it decides it is about the trip, finds that it is a place on the route, researches it, and adds it to the draft plan as a suggested option in Explore, with the idea as its source. It publishes a small change like this one itself.",
      action: async (ctx) => {
        const id = await ideaId(ctx, TITLE);
        ctx.remember.idea = id;
        await ack(ctx, { backlog: [{ id, status: "triaging" }] });
        await ctx.routine.plan(["add", "restaurants", `id=${ITEM}`, "name_en=Harbour fish market", "city=lisbon", "status=suggested", `source=${id}`, "source_type=idea", "cuisine=Seafood", "tier=local", "notes=Opens early. A made-up entry for the guide."]);
        await publish(ctx, "Added the fish market idea as an option");
      },
    },
    {
      id: "routine-acks",
      lane: "routine",
      label: "Names the idea and closes it",
      words: "It gives the idea a real title and kind (never 'Link from ...'), and acknowledges it as done with one plain sentence saying where it went. A question it cannot settle from the idea itself would be asked here instead: see 'A question about an idea'.",
      action: async (ctx) => {
        await ack(ctx, { backlog: [{ id: ctx.remember.idea, status: "done", title: TITLE, type: "restaurant", resolution_note: "Added to Explore, under Food in Lisbon, as a suggestion." }] });
      },
    },
    {
      id: "idea-closed",
      lane: "result",
      label: "The idea shows as done",
      words: "The traveler sees their idea closed, with the routine's sentence saying where it went.",
      as: "traveler",
      screenshot: true,
      caption: "Ideas, with the idea closed",
      action: async ({ page }) => {
        await open(page, "/backlog");
        await page.getByRole("button", { name: /^Closed/ }).click();
        await centre(page.getByText(TITLE).first());
      },
    },
    {
      id: "in-explore",
      lane: "result",
      label: "The place is in Explore",
      words: "The new option is in Food for everyone, marked as suggested, where the group can react to it. The group, not the routine, decides whether it joins a day.",
      screenshot: true,
      caption: "Food in Explore, with the new option",
      action: async ({ page }) => {
        await open(page, "/food");
        await openOptions(page);
        await centre(page.getByText("Harbour fish market").first());
      },
    },
  ],
};
