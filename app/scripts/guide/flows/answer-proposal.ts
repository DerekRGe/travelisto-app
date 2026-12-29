import type { Flow } from "../flow";
import { ack, centre, DAYS, ideaId, open, publish } from "./helpers";

const IDEA = "Sunrise swim at Carcavelos beach";
const PROPOSAL = "2026-12-03-71";
const TITLE = "Add a sunrise swim to the first full day";
const ITEM = "gd-sunrise-swim";

export const answerProposal: Flow = {
  id: "answer-proposal",
  title: "Answering a proposal",
  summary: "A change to the plan is put to the group as a proposal. Travelers approve it or ask for changes; it closes under the trip's rule, and the routine then puts it into the plan.",
  who: "The travelers, while planning",
  steps: [
    {
      id: "routine-proposes",
      lane: "routine",
      label: "Writes a proposal",
      words: "A traveler's idea asks for a change to what the group does. The routine writes it as a proposal in plain words (what changes, why, who asked, and how it passes), links the idea to it and marks the idea in a change set. A big change would go to the owner alone instead.",
      day: DAYS.planning,
      action: async (ctx) => {
        const id = await ideaId(ctx, IDEA);
        ctx.remember.idea = id;
        const put = await ctx.routine.call("PUT", `/api/triage/plan/changesets/${PROPOSAL}`, {
          data: { id: PROPOSAL, date: "2026-12-03", title: TITLE, proposed_by: "triage", backlog_ids: [id], affects: ["lx-belem-walk"], published: "2026-12-03T09:00:00+00:00" },
          body: "Blair asked for an early swim. It fits before the Belém walk on the first full day and costs nothing.\n\n**What changes:**\n- A sunrise swim at Carcavelos beach, 07:00, before the Belém walk.\n\nIt goes into the draft if more of you approve than ask for changes within two days.",
        });
        if (put.status >= 300) throw new Error(`the proposal was refused (${put.status}): ${JSON.stringify(put.json).slice(0, 300)}`);
        await ack(ctx, { backlog: [{ id, status: "in-changeset", changeset_id: PROPOSAL, resolution_note: "Put to the group as a proposal." }] });
        await publish(ctx, "Proposed a sunrise swim");
      },
    },
    {
      id: "asked",
      lane: "result",
      label: "The group is asked",
      words: "Every traveler finds the proposal in Approvals, with the rule in one plain sentence: when it closes and what decides it. Nobody has to wait for the last person to open the app.",
      as: "traveler-2",
      screenshot: true,
      caption: "Approvals, with the open proposal",
      action: async ({ page }) => {
        await open(page, "/approvals");
        await centre(page.getByText(TITLE).first());
      },
    },
    {
      id: "approve",
      lane: "person",
      label: "A traveler approves",
      words: "A traveler taps Approve. Their answer is recorded and the card shows how many have answered. It can be changed any time until the proposal closes.",
      screenshot: true,
      caption: "The proposal, approved",
      action: async ({ page }) => {
        const card = page.getByRole("article").filter({ hasText: TITLE }).first();
        await card.getByRole("button", { name: /^Approve/ }).click();
        await card.getByText(/You approved|Approved/).first().waitFor();
        await centre(card);
      },
    },
    {
      id: "ask-changes",
      lane: "person",
      label: "Another asks for changes",
      words: "Another traveler taps Ask for changes and says what should change. The owner sees the note. While as many have asked for changes as approved, the card says it is on hold; under this trip's rule it goes ahead once more approve than ask.",
      as: "traveler",
      screenshot: true,
      caption: "Ask for changes, with a note",
      action: async ({ page }) => {
        await open(page, "/approvals");
        const card = page.getByRole("article").filter({ hasText: TITLE }).first();
        await card.getByRole("button", { name: "Ask for changes" }).click();
        await card.getByLabel("What should change?").fill("Could it be 07:30? Sunrise is later in February.");
        await card.getByRole("button", { name: "Send request" }).click();
        await page.getByText(/^Sent\./).waitFor();
        await centre(card);
      },
    },
    {
      id: "owner-approves",
      lane: "person",
      label: "The owner approves",
      words: "The owner approves too. That is two approvals to one request for changes.",
      as: "owner",
      screenshot: true,
      caption: "The owner's view of the proposal",
      action: async ({ page }) => {
        await open(page, "/approvals");
        const card = page.getByRole("article").filter({ hasText: TITLE }).first();
        await card.getByRole("button", { name: /^Approve/ }).click();
        await card.getByText(/You approved|Approved/).first().waitFor();
        await centre(card);
      },
    },
    {
      id: "closes",
      lane: "app",
      label: "It closes under the rule",
      words: "When the time the rule allows has gone (the day was moved on in the preview), the proposal closes. Two approved and one asked for changes, so it is marked Passed under Closed. It now waits for the routine to put it into the plan.",
      day: "2026-12-06",
      screenshot: true,
      caption: "Approvals, three days later",
      action: async ({ page }) => {
        await open(page, "/approvals");
        await page.getByText("Closed", { exact: true }).first().click();
        await centre(page.getByText(/Passed/).first());
      },
    },
    {
      id: "routine-applies",
      lane: "routine",
      label: "Puts it into the plan",
      words: "On its next run the routine finds the passed proposal. It makes the plan match (here, a chosen activity), records the date it was accepted, acknowledges the proposal and closes the idea it carried, then publishes.",
      action: async (ctx) => {
        await ctx.routine.plan(["add", "experiences", `id=${ITEM}`, "city=lisbon", "kind=activity", "name_en=Sunrise swim at Carcavelos beach", "status=chosen", "decided_on=2026-12-06", "date=2027-02-10", "start_time=07:30", "duration=1h", `source=${PROPOSAL}`]);
        const put = await ctx.routine.call("PUT", `/api/triage/plan/changesets/${PROPOSAL}`, {
          data: { id: PROPOSAL, date: "2026-12-03", title: TITLE, proposed_by: "triage", backlog_ids: [ctx.remember.idea], affects: [ITEM], published: "2026-12-03T09:00:00+00:00", accepted_on: "2026-12-06" },
          body: "Blair asked for an early swim. It goes before the Belém walk on the first full day and costs nothing.",
        });
        if (put.status >= 300) throw new Error(`writing the accepted proposal was refused (${put.status}): ${JSON.stringify(put.json).slice(0, 300)}`);
        await ack(ctx, { backlog: [{ id: ctx.remember.idea, status: "done", resolution_note: "The group approved it. A sunrise swim is in the plan." }] });
        const closed = await ctx.routine.call("POST", "/api/triage/proposals/ack", { ids: [PROPOSAL] });
        if (closed.status >= 300) throw new Error(`acknowledging the proposal was refused (${closed.status}): ${JSON.stringify(closed.json).slice(0, 300)}`);
        await publish(ctx, "Put the sunrise swim into the plan");
      },
    },
    {
      id: "in-the-plan",
      lane: "result",
      label: "It is in the plan",
      words: "The proposal reads In the plan and is logged in Decisions. The activity is a chosen option for everyone, and the traveler's idea is closed with the group's answer.",
      as: "traveler",
      screenshot: true,
      caption: "Experiences, with the swim chosen",
      action: async ({ page }) => {
        await open(page, "/experiences");
        await centre(page.getByText("Sunrise swim at Carcavelos beach").first());
      },
    },
  ],
};
