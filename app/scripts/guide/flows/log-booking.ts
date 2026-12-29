import type { Page } from "@playwright/test";
import type { Flow } from "../flow";
import { ack, centre, DAYS, open } from "./helpers";

const TOUR = "si-coast-tour";
const TOUR_NAME = "Sintra coast tour";

/** The number on a Bookings tab ("To book 7", "Booked 1"). Throws when the tab is not there, so a page that changed is a step that fails. */
async function tab(page: Page, name: "To book" | "Booked"): Promise<number> {
  const text = await page.getByRole("button", { name: new RegExp(`^${name}\\s*\\d+$`) }).first().innerText();
  return Number(/\d+/.exec(text)?.[0]);
}

export const logBooking: Flow = {
  id: "log-booking",
  title: "Logging a booking",
  summary: "A traveler says they booked something and gives the details. It is on the Bookings page and in the budget at once; the routine lines the plan up with it.",
  who: "A traveler, while planning",
  steps: [
    {
      id: "to-book",
      lane: "person",
      label: "Finds it under To book",
      words: "On Bookings, what still needs booking is listed with its deadline and who it is for. A traveler who booked the Sintra tour somewhere else opens it and taps I booked this. (Forwarding the confirmation email to the trip's own address does the same through the routine.)",
      as: "traveler",
      day: DAYS.planning,
      screenshot: true,
      caption: "Bookings, with what is still to book",
      action: async ({ page }) => {
        await open(page, "/bookings");
        await centre(page.getByText(TOUR_NAME).first());
      },
    },
    {
      id: "fill-booking",
      lane: "person",
      label: "Gives provider, number and cost",
      words: "The sheet offers three ways in: forward the confirmation email, add a screenshot or PDF as the ticket, or enter the basics by hand. By hand it asks for the confirmation number and what was paid; who they booked with, a cancellation date and a note are optional.",
      screenshot: true,
      caption: "The booking form, filled in",
      action: async (ctx) => {
        const { page } = ctx;
        ctx.remember.toBook = String(await tab(ctx.page, "To book"));
        ctx.remember.booked = String(await tab(ctx.page, "Booked"));
        await page.getByText(TOUR_NAME).first().locator("xpath=ancestor::*[self::li or self::article][1]").getByRole("button", { name: "I booked this" }).click();
        const dialog = page.getByRole("dialog").last();
        await dialog.getByLabel("Confirmation number").first().fill("GUIDE123");
        await dialog.getByLabel("Amount paid").fill("90");
        await dialog.getByLabel("Amount paid").scrollIntoViewIfNeeded();
      },
    },
    {
      id: "saved-booking",
      lane: "app",
      label: "Saves it and counts the money",
      words: "The app saves the booking at once, moves the item from To book to Booked on the Bookings page, and adds what was paid to the budget. Whoever booked is shown on it.",
      screenshot: true,
      caption: "Bookings, with the tour under Booked",
      action: async (ctx) => {
        const { page } = ctx;
        await page.getByRole("dialog").last().getByRole("button", { name: "Save booking" }).click();
        await page.getByText(/Booking saved/).waitFor();
        await open(page, "/bookings");
        // The change itself, not a heading: one thing less to book and one more booked. A page that did not change fails this step.
        const [toBook, booked] = [await tab(page, "To book"), await tab(page, "Booked")];
        if (toBook !== Number(ctx.remember.toBook) - 1 || booked !== Number(ctx.remember.booked) + 1) throw new Error(`the booking did not change the tabs: To book ${ctx.remember.toBook} -> ${toBook}, Booked ${ctx.remember.booked} -> ${booked}`);
        await page.getByRole("button", { name: /^Booked/ }).click();
        await centre(page.getByText(TOUR_NAME).first());
      },
    },
    {
      id: "routine-lines-up",
      lane: "routine",
      label: "Lines the plan up with it",
      words: "On its next run the routine reads each new booking. A booking is a decision, so an option still only suggested becomes chosen. Where the booked details differ from the plan (a time, a date, a flight number), it changes the plan to match, with no proposal. Only a booking that cannot become the plan goes to the owner. Then it acknowledges the booking.",
      action: async (ctx) => {
        const list = await ctx.routine.call("GET", "/api/triage/bookings");
        const rows = (list.json as { bookings?: { id: string; version: number; target_id: string }[] }).bookings ?? [];
        const mine = rows.find((b) => b.target_id === TOUR);
        if (!mine) throw new Error("the new booking is not in the routine's list of bookings");
        await ack(ctx, { bookings_synced: [{ id: mine.id, version: mine.version }] });
      },
    },
    {
      id: "plan-agrees",
      lane: "result",
      label: "The plan shows it booked",
      words: "The item shows as booked wherever it appears. In Explore the tour no longer says To book: it says Booked.",
      screenshot: true,
      caption: "Experiences, with the tour booked",
      action: async ({ page }) => {
        await open(page, "/experiences");
        const card = page.getByText(TOUR_NAME).first().locator("xpath=ancestor::*[self::li or self::article or self::button or self::a][1]");
        await card.waitFor();
        const text = await card.innerText();
        // The specific change: before the booking this card said "To book" (Home and Bookings did). Now it must not, and must say it is booked.
        if (/To book/.test(text) || !/Booked/i.test(text)) throw new Error(`the tour's card did not change to booked: "${text.replace(/\s+/g, " ")}"`);
        await centre(card);
      },
    },
  ],
};
