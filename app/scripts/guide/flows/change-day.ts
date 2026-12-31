import type { Flow } from "../flow";
import { centre, open } from "./helpers";

const DAY = "2027-02-11";
const AFTER_IT = "2027-02-12";
const TITLE = "Into the hills";
const WENT = "The old convent";

export const changeDay: Flow = {
  id: "change-day",
  title: "Changing a day, and saying what really happened",
  summary: "A traveler changes a day on the day itself: its title, its summary, any stop. Everyone sees it at once, during the trip and after it, with no publish and no assistant.",
  who: "A traveler, on any day the group may change",
  steps: [
    {
      id: "open-day",
      lane: "person",
      label: "Opens the day",
      words: "The Day page is where a day is changed. Edit day, beside the stops, turns each stop into one short row; the title, the summary and Add a stop are there too. A day that has passed is changed the same way, unless an owner has locked past days.",
      as: "traveler",
      day: AFTER_IT,
      screenshot: true,
      caption: "Yesterday, being edited",
      action: async ({ page }) => {
        await open(page, `/itinerary/${DAY}`);
        await page.getByRole("button", { name: "Edit day" }).click();
      },
    },
    {
      id: "change-title",
      lane: "person",
      label: "Changes the title",
      words: "The first row opens the title and the summary. Save, and that is all: nothing is published and no comment is asked for.",
      screenshot: true,
      caption: "The title and summary, open for a change",
      action: async ({ page }) => {
        await page.getByRole("button", { name: /^Edit Title and summary/ }).click();
        await page.getByLabel("Title of the day").fill(TITLE);
      },
    },
    {
      id: "change-stop",
      lane: "person",
      label: "Changes a stop",
      words: "A tap on a stop opens its name, times and note. More holds how you get there, another day, who it is for and whether it is optional. It works the same for a stop of the plan and one a traveler added.",
      screenshot: true,
      caption: "One stop's form",
      action: async ({ page }) => {
        await page.getByRole("button", { name: "Save", exact: true }).click();
        await page.getByRole("heading", { level: 1, name: TITLE }).waitFor();
        await page.getByRole("button", { name: /^Edit.*Check in at/ }).click();
        const form = page.getByRole("dialog", { name: "Edit this stop" });
        await form.getByLabel("Starts").fill("11:30");
      },
    },
    {
      id: "did-not-go",
      lane: "app",
      label: "Asks where they went instead",
      words: "Didn't go, in a stop's small menu, asks what happened. Just skip it crosses the stop out. We went somewhere else asks where: they type a name or pick a place near by.",
      screenshot: true,
      caption: "Didn't go to Pena Park trail",
      action: async ({ page }) => {
        await page.getByRole("dialog", { name: "Edit this stop" }).getByRole("button", { name: "Save" }).click();
        const more = page.getByRole("button", { name: "More for Pena Park trail" });
        await centre(more);
        await more.click();
        await page.getByRole("menuitem", { name: "Didn't go", exact: true }).click();
        await page.getByRole("dialog", { name: "Didn't go to Pena Park trail" }).waitFor();
      },
    },
    {
      id: "everyone-sees",
      lane: "result",
      label: "Everyone sees the day as it was",
      words: "The place they went to takes the stop's time and is marked Went; the first stop stays, crossed out, with Undo beside it. The others see the day this way at once.",
      screenshot: true,
      caption: "The same day, as another traveler sees it",
      action: async ({ page, as }) => {
        const stored = page.waitForResponse((r) => r.url().endsWith("/api/stops/changes") && r.ok());
        await page.getByRole("button", { name: "We went somewhere else" }).click();
        await page.getByLabel("Name of the place").fill(WENT);
        await page.getByRole("button", { name: "Add it to the day" }).click();
        await stored;
        await as("traveler-2");
        await open(page, `/itinerary/${DAY}`);
        await centre(page.getByText(WENT).first());
      },
    },
    {
      id: "history",
      lane: "app",
      label: "Keeps who changed what",
      words: "History, in Edit day, lists each change with who made it and when. Any one of them can be put back without touching the others. A day after the last change to a finished day, the app writes it into the plan by itself.",
      screenshot: true,
      caption: "The day's history",
      action: async ({ page }) => {
        await page.getByRole("button", { name: "Edit day" }).click();
        await page.getByRole("button", { name: "History" }).click();
        await page.getByRole("dialog", { name: /^Changes to/ }).waitFor();
      },
    },
  ],
};
