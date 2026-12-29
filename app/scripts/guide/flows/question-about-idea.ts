import type { Flow } from "../flow";
import { ack, centre, DAYS, ideaId, open } from "./helpers";

const TITLE = "Night market video from a friend";
const LINK = "https://www.tiktok.com/@example/video/1234567890";

export const questionAboutIdea: Flow = {
  id: "question-about-idea",
  title: "A question about an idea",
  summary: "When the routine cannot tell what an idea is, it asks. The question goes first to whoever added the idea, who can answer it or send it on to the whole group with one tap.",
  who: "The traveler who added the idea",
  steps: [
    {
      id: "adds-link",
      lane: "person",
      label: "Adds a link nobody can open",
      words: "A traveler shares a video link as an idea. The video is one the routine cannot read, and the idea says nothing else about it.",
      as: "traveler",
      day: DAYS.planning,
      action: async (ctx) => {
        const res = await ctx.member("traveler", "POST", "/api/backlog", { type: "tiktok", title: TITLE, body: LINK });
        if (res.status >= 300) throw new Error(`the idea was refused (${res.status})`);
        await open(ctx.page, "/backlog");
      },
      screenshot: true,
      caption: "Ideas, with the new link waiting",
    },
    {
      id: "routine-asks",
      lane: "routine",
      label: "Asks one specific question",
      words: "On its next run the routine cannot tell what the video shows or whether it is about this trip. It asks one specific question that can be answered in a sentence, and leaves the idea open. Because the answer would not change any day's plan, the question is for whoever added the idea, not the whole group.",
      action: async (ctx) => {
        const id = await ideaId(ctx, TITLE);
        ctx.remember.idea = id;
        await ack(ctx, { backlog: [{ id, status: "question", resolution_note: "Which town is this night market in, and is it open in February?" }] });
      },
    },
    {
      id: "sharer-sees",
      lane: "result",
      label: "It goes first to the person who added it",
      words: "The traveler who added the idea sees the question on it, marked as asked of them first. The rest of the group is not asked, and not pinged. They can answer in the comments, or tap Ask everyone.",
      as: "traveler",
      screenshot: true,
      caption: "The idea, with the question for its author",
      action: async ({ page }) => {
        await open(page, "/backlog");
        await centre(page.getByText(/Which town is this night market in/).first());
      },
    },
    {
      id: "ask-everyone",
      lane: "person",
      label: "Answers, or asks everyone",
      words: "If they know, they answer in the comments and the routine acts on that answer alone on its next run. If they do not, they tap Ask everyone, and the question goes to the whole group.",
      screenshot: true,
      caption: "The idea after Ask everyone",
      action: async ({ page }) => {
        await page.getByText(/Which town is this night market in/).first().click();
        await page.getByRole("button", { name: "Ask everyone" }).first().click();
        await centre(page.getByText(/Which town is this night market in/).first());
      },
    },
    {
      id: "group-sees",
      lane: "result",
      label: "Now the whole group sees it",
      words: "Another traveler now finds the question among the group's ideas and can answer it. A question whose answer would change a day's stops, times or who goes goes to the group from the start; so does a question about an idea whose author has left the trip.",
      as: "traveler-2",
      screenshot: true,
      caption: "The question, as another traveler sees it",
      action: async ({ page }) => {
        await open(page, "/backlog");
        await page.getByRole("button", { name: "Everyone's" }).click();
        await centre(page.getByText(/Which town is this night market in/).first());
      },
    },
  ],
};
