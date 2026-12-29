import type { Flow, Role, Step } from "../flow";
import { DAYS, open } from "./helpers";

/** One picture of Home as a kind of member on a day of the trip: the phase follows the day the preview was set to. */
const home = (id: string, as: Role, day: string, lane: Step["lane"], label: string, words: string, caption: string): Step => ({
  id,
  lane,
  label,
  words,
  as,
  day,
  screenshot: true,
  caption,
  action: async ({ page }) => {
    await open(page, "/");
  },
});

/** The portal and a new trip are on the preview's port at their own hostnames (`portal.localhost`, `<address>.localhost`). */
const onPort = (base: string, host: string): string => `http://${host}:${new URL(base).port}/`;
const NEW_NAME = "Ridge Walk";
const NEW_ADDRESS = "ridge-walk";
const stepOf = (name: string) => new RegExp(`^Step \\d+ of \\d+: ${name}$`);

export const tripLife: Flow = {
  id: "trip-life",
  title: "The trip's life: planning, final week, on the trip, after",
  summary: "A trip starts in the portal, then follows its own calendar. Home and the tabs change as the trip comes closer, while it is under way and after it, and they differ for the owner, a traveler and a follower.",
  who: "Everyone on the trip",
  steps: [
    {
      id: "open-portal",
      lane: "person",
      label: "Opens New trip in the portal",
      words: "A trip starts in the portal, which belongs to no trip. Someone who is allowed to make trips (a platform admin, or anyone given that right) opens it, sees their trips and taps New trip.",
      as: "owner",
      day: DAYS.planning,
      screenshot: true,
      caption: "The portal, with Your trips and New trip",
      action: async ({ page, base }) => {
        await page.goto(onPort(base, "portal.localhost"));
        await page.getByRole("link", { name: "New trip" }).waitFor();
      },
    },
    {
      id: "answer-form",
      lane: "person",
      label: "Answers the first questions",
      words: "A form of a few steps sets the trip up. The first two ask for its name, where it is, the first destinations and the dates. Every later answer has a default and can be changed after, and Skip to the review is offered once the required ones are done.",
      screenshot: true,
      caption: "The setup form, on When",
      action: async ({ page }) => {
        await page.getByRole("link", { name: "New trip" }).click();
        await page.getByText(stepOf("The trip")).waitFor();
        await page.getByLabel("Trip name").fill(NEW_NAME);
        await page.getByLabel("Where is it? Country or region").fill("Portugal");
        await page.getByLabel(/^First destinations/).fill("Lisbon");
        await page.getByLabel(/^First destinations/).press("Enter");
        await page.getByRole("button", { name: "Next", exact: true }).click();
        await page.getByText(stepOf("When")).waitFor();
        await page.getByLabel("First day").fill("2027-05-01");
        await page.getByLabel("Last day").fill("2027-05-10");
        await page.getByLabel("Time zone of the trip").selectOption("Europe/Lisbon");
      },
    },
    {
      id: "create-trip",
      lane: "app",
      label: "Creates the trip at its own address",
      words: "On Create trip the app makes the trip: its own database, its owner, its look and its address, which follows the name. The next page says the trip is ready and where it is.",
      screenshot: true,
      caption: "The page after Create trip",
      action: async ({ page }) => {
        const skip = page.getByRole("button", { name: "Skip to the review" });
        for (let i = 0; i < 4 && !(await skip.isVisible()); i++) await page.getByRole("button", { name: "Next", exact: true }).click();
        await skip.click();
        await page.getByText(stepOf("Review")).waitFor();
        await page.getByRole("button", { name: "Create trip" }).click();
        await page.getByRole("heading", { name: `${NEW_NAME} is ready`, level: 1 }).waitFor({ timeout: 30_000 });
      },
    },
    {
      id: "empty-trip",
      lane: "result",
      label: "An empty trip, ready to plan",
      words: "The new trip opens at its own address with an empty plan, and its owner fills it in, by hand and by dropping ideas that the routine turns into the plan. The rest of this flow shows a trip that already has a plan, as it moves through its four phases.",
      screenshot: true,
      caption: "Home of the new, empty trip",
      action: async ({ page, base }) => {
        await page.goto(onPort(base, `${NEW_ADDRESS}.localhost`));
        await page.getByRole("heading", { level: 1 }).first().waitFor({ timeout: 30_000 });
      },
    },
    home(
      "planning-owner",
      "owner",
      DAYS.planning,
      "app",
      "Planning: the owner's Home",
      "While the trip is being planned, Home counts the days to go and says what is next on the trip, with the route on a map. Below it come the questions about ideas that anyone can answer and the things to do before leaving. The tabs are Home, Days, Explore, Prepare and More, and the Add button is at the top.",
      "Home while planning, as the owner",
    ),
    home(
      "planning-traveler",
      "traveler",
      DAYS.planning,
      "result",
      "Planning: a traveler's Home",
      "A traveler's Home is the same as the owner's while planning: the same tabs and the same Add button. What differs is what each may decide: a big change comes as a proposal that only the owner decides.",
      "Home while planning, as a traveler",
    ),
    home(
      "planning-follower",
      "follower",
      DAYS.planning,
      "result",
      "Planning: a follower's Home",
      "A follower sees a quieter Home: the days to go, a welcome that says they can follow along, the trip's clock beside their own, and the route. The tabs are Now, Days, Journal and Map. There is no Add button, and bookings and costs stay with the travelers.",
      "Home while planning, as a follower",
    ),
    home(
      "final-owner",
      "owner",
      DAYS.finalWeek,
      "app",
      "Final week: the owner's Home",
      "In the final week Home leads with the days left and puts the Documents first, then the things still to do before leaving, each marked with how late it is. The tabs are the same as while planning.",
      "Home in the final week, as the owner",
    ),
    home("final-traveler", "traveler", DAYS.finalWeek, "result", "Final week: a traveler's Home", "A traveler sees the same final-week Home as the owner: the documents to have on the phone, and what is still to do.", "Home in the final week, as a traveler"),
    home("final-follower", "follower", DAYS.finalWeek, "result", "Final week: a follower's Home", "A follower's Home keeps its welcome and the days to go, with the same Now, Days, Journal and Map tabs.", "Home in the final week, as a follower"),
    home(
      "trip-owner",
      "owner",
      DAYS.onTrip,
      "app",
      "On the trip: the owner's Home",
      "When the trip starts the app changes shape. A note says the trip has started, so Map and Spend are now up front and everything else is in More. Home shows today: the day's map, its title, what is next with Directions, Went, Paid and Photo, and a way to tell family where you are.",
      "Home on the trip, as the owner",
    ),
    home("trip-traveler", "traveler", DAYS.onTrip, "result", "On the trip: a traveler's Home", "A traveler's Home on the trip is the same: today, the next stop and the four things done at a stop. The tabs are Home, Days, Map, Spend and More.", "Home on the trip, as a traveler"),
    home(
      "trip-follower",
      "follower",
      DAYS.onTrip,
      "result",
      "On the trip: a follower's Home",
      "A follower's Home becomes where the group is now: the city and day, what the group is doing now and next, where they sleep tonight and the weather. The tabs stay Now, Days, Journal and Map, and nothing asks them to do anything.",
      "Home on the trip, as a follower",
    ),
    home(
      "after-owner",
      "owner",
      DAYS.after,
      "app",
      "After: the owner's Home",
      "After the trip, Home says 'Home again' with the trip's dates and size and opens the Keepsake, the trip day by day as it happened. A note says Journal and Spend are now up front, and Your balance is on Home.",
      "Home after the trip, as the owner",
    ),
    home("after-traveler", "traveler", DAYS.after, "result", "After: a traveler's Home", "A traveler sees the same after-trip Home, with their own balance. The Add button now offers only photos and spends.", "Home after the trip, as a traveler"),
    home("after-follower", "follower", DAYS.after, "result", "After: a follower's Home", "A follower's Home says the group is home and offers the Keepsake. The Keepsake joins their tabs: Now, Days, Journal, Map and Keepsake.", "Home after the trip, as a follower"),
  ],
};
