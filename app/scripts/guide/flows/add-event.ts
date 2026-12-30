import type { Flow } from "../flow";
import { centre, DAYS, open, openAddSheet, publish } from "./helpers";

const WHAT = "Potluck dinner";
const WHERE = "12 Rose Street, Sintra";
const DAY = "2027-02-11";
const PLACE = "gd-potluck-dinner";

export const addEvent: Flow = {
  id: "add-event",
  title: "Adding an event to a day",
  summary: "A traveler puts a dinner, a party or a potluck on a day, with its time and address. It is on the day at once; the routine puts its address on the map.",
  who: "A traveler, before or on the trip",
  steps: [
    {
      id: "open-event",
      lane: "person",
      label: "Add, then Event on a day",
      words: "From any page a traveler taps Add and chooses Event on a day. It is offered while planning, in the final week and on the trip, to travelers who may change a day, and not after the trip.",
      as: "traveler",
      day: DAYS.onTrip,
      screenshot: true,
      caption: "The Add sheet with Event on a day",
      action: async ({ page }) => {
        await open(page, `/itinerary/${DAY}`);
        await openAddSheet(page);
      },
    },
    {
      id: "fill-event",
      lane: "person",
      label: "Says what, when and where",
      words: "A short form: what it is, which day, when it starts and ends. Under 'Where and a note' go the address and a note for the group. Only days the group may change straight away are offered; for any other day the form says so and points to Suggest a change.",
      screenshot: true,
      caption: "The event form, filled in",
      action: async ({ page }) => {
        await page.getByRole("dialog", { name: "Add" }).getByRole("button", { name: /Event on a day/ }).click();
        const form = page.getByRole("dialog", { name: "Add an event" });
        await form.getByLabel("What").fill(WHAT);
        await form.getByRole("combobox", { name: /^Day/ }).selectOption(DAY);
        await form.getByLabel("Starts").fill("18:00");
        await form.getByLabel(/^Ends/).fill("22:00");
        await form.getByText("Where and a note").click();
        await form.getByLabel(/^Where/).fill(WHERE);
        await form.getByLabel(/^Note/).fill("Bring a dish to share");
      },
    },
    {
      id: "on-the-day",
      lane: "app",
      label: "Puts it on the day at once",
      words: "The app makes the same change as Add a stop on the day itself. The event is on the day for everyone with its time and the address as typed, though not on the map yet: it has no pin.",
      screenshot: true,
      caption: "The day, with the event",
      action: async ({ page }) => {
        await page.getByRole("dialog", { name: "Add an event" }).getByRole("button", { name: "Add to the day" }).click();
        await page.getByText(/^Added to/).waitFor();
        await open(page, `/itinerary/${DAY}`);
        await centre(page.getByText(WHAT).first());
      },
    },
    {
      id: "routine-places",
      lane: "routine",
      label: "Finds the address, makes a place",
      words: "On its next run the routine reads the events added with an address and no place. It finds the address and makes it a place with a pin, then tells the app which place the event now refers to. An address a group typed for an event is meant to be plotted, a home's included; it copies no other home address.",
      note: "The coordinates in this guide are made up: no map or search service is called.",
      action: async (ctx) => {
        const pending = await ctx.routine.call("GET", "/api/triage/pending");
        const places = (pending.json as { stop_places?: { id: string; address: string }[] }).stop_places ?? [];
        const edit = places.find((p) => p.address === WHERE);
        if (!edit) throw new Error(`the event is not in the routine's list of events to place (${places.length} listed)`);
        await ctx.routine.plan(["add", "places", `id=${PLACE}`, "city=sintra", "kind=other", "name_en=Potluck dinner", `address_local=${WHERE}`, "lat=38.6001", "lng=-8.3001", "notes=Coordinates made up for the guide."]);
        const placed = await ctx.routine.call("POST", "/api/triage/stop-edits/placed", { placed: [{ id: edit.id, item_id: PLACE }] });
        if (placed.status >= 300) throw new Error(`placing the event was refused (${placed.status})`);
        await publish(ctx, "Put the potluck's address on the map");
      },
    },
    {
      id: "on-the-map",
      lane: "result",
      label: "A pin on the map, and Directions",
      words: "The event's stop now points to a place, so the day shows it with its address and Directions work. The same place appears on the map.",
      screenshot: true,
      caption: "The day, with the event placed",
      action: async ({ page }) => {
        await open(page, `/itinerary/${DAY}`);
        await centre(page.getByText(WHAT).first());
      },
    },
  ],
};
