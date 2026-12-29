import type { Flow } from "../flow";
import { centre, DAYS, open, openOptions, publish } from "./helpers";

const NAME = "Ribeira Noodle Bar";
/** A made-up 12-hex name for the sample photo (the app names photo files this way). */
const PHOTO = "a1b2c3d4e5f6";

export const addRestaurant: Flow = {
  id: "add-restaurant",
  title: "Adding a restaurant",
  summary: "A traveler adds a place to eat from Explore. The whole group sees it straight away, marked as still being filled in; the routine finishes its details and adds a photo with its credit.",
  who: "A traveler, while planning",
  steps: [
    {
      id: "open-form",
      lane: "person",
      label: "Opens Add in Explore",
      words: "In Explore, on the Food page, a traveler taps Add. The same form opens from the Add button's sheet (Add to Explore) on any page. One form serves every kind of option: restaurant, hotel, experience, shop.",
      as: "traveler",
      day: DAYS.planning,
      screenshot: true,
      caption: "The Add to Explore form",
      action: async ({ page }) => {
        await open(page, "/food");
        await page.getByRole("button", { name: "Add to Explore" }).first().click();
        await page.getByRole("dialog", { name: "Add to Explore" }).waitFor();
      },
    },
    {
      id: "fill-form",
      lane: "person",
      label: "Gives a name and a city",
      words: "They write the place's name and choose the city. A map link is optional: with one, the place is on the map at once; without, the routine finds it later. A name the city already has is pointed out, so nobody adds the same place twice.",
      screenshot: true,
      caption: "The form, filled in",
      action: async ({ page }) => {
        const form = page.getByRole("dialog", { name: "Add to Explore" });
        await form.getByLabel("Name").fill(NAME);
        const city = form.getByLabel("City");
        if ((await city.count()) > 0 && (await city.first().isVisible())) await city.first().selectOption({ label: "Lisbon" });
      },
    },
    {
      id: "added",
      lane: "app",
      label: "Shows it to everyone",
      words: "The app writes it into the plan's draft as a suggestion and the group sees it in Explore at once, marked 'New · details coming'. People can react to it already. The details (cuisine, price, hours, a photo) are not filled in yet.",
      screenshot: true,
      caption: "Food, with the new place marked 'details coming'",
      action: async ({ page }) => {
        await page.getByRole("dialog", { name: "Add to Explore" }).getByRole("button", { name: /^Add/ }).last().click();
        await page.getByText(/^Added\./).waitFor();
        await open(page, "/food");
        await openOptions(page);
        await centre(page.getByText(NAME).first());
      },
    },
    {
      id: "routine-fills",
      lane: "routine",
      label: "Fills in the details",
      words: "On its next run the routine finds the option in its list of hand-added places. It looks the place up (its map link, the official site, reviews) and fills only the empty fields: cuisine, price level, hours in the notes. What it cannot find stays missing, and the row says so. It never renames, hides or rejects an option a person added.",
      action: async (ctx) => {
        const status = JSON.parse((await ctx.routine.plan(["status", "--triage"])).join("")) as { quickAdds: string[]; quickAddChanges: Record<string, number> };
        const id = status.quickAdds.find((q) => q.includes("noodle"));
        if (!id) throw new Error(`the new place is not in the routine's list of hand-added places (${status.quickAdds.join(", ") || "empty"})`);
        ctx.remember.item = id;
        ctx.remember.change = String(status.quickAddChanges[id] ?? "");
        const got = (await ctx.routine.plan(["get", id])).join("\n");
        const revision = /revision[: ]+(\d+)/i.exec(got)?.[1];
        if (!revision) throw new Error(`"plan get" printed no revision for ${id}`);
        const set = (await ctx.routine.plan(["set", id, "--revision", revision, "cuisine=Noodles", "tier=local", "price_local_pp=8-14", "notes=Opening hours not found yet."])).join("\n");
        ctx.remember.revision = /revision[: ]+(\d+)/i.exec(set)?.[1] ?? revision;
      },
    },
    {
      id: "routine-photo",
      lane: "routine",
      label: "Adds a photo with its credit",
      words: "It then adds a photo of the place, a stored copy, never a link to another site. The photo row records where it came from, who made it and the day it was found; a row without those is refused. The sample here is a flat-colour picture, made up for the guide.",
      note: "No photo is fetched from anywhere. The guide uploads a generated picture and records a made-up credit, so that the credit line can be shown.",
      action: async (ctx) => {
        await ctx.routine.samplePhoto(PHOTO, [201, 150, 98]);
        const res = await ctx.routine.call("PUT", `/api/triage/plan/images/${ctx.remember.item}`, {
          data: { id: ctx.remember.item, file: PHOTO, credit: "Photo: made-up sample image", source_url: "https://example.test/sample-noodle-bar", permission: "credited", title: "A plain sample picture", checked_on: "2026-12-03" },
        });
        if (res.status >= 300) throw new Error(`the photo row was refused (${res.status}): ${JSON.stringify(res.json).slice(0, 300)}`);
      },
    },
    {
      id: "routine-publish",
      lane: "routine",
      label: "Checks, publishes, marks it filled",
      words: "The run checks the whole draft, publishes this small change itself, and only then marks the option filled in, which clears 'details coming' in Explore. If a check fails on a row it did not write, it leaves the draft unpublished and says so in its summary.",
      action: async (ctx) => {
        await ctx.routine.plan(["check"]);
        await publish(ctx, "Filled in the noodle bar");
        await ctx.routine.plan(["filled", `${ctx.remember.item}:${ctx.remember.change}:${ctx.remember.revision}`]);
      },
    },
    {
      id: "filled",
      lane: "result",
      label: "Details and photo arrive",
      words: "Everyone now sees the option with its cuisine, price level and photo, and the mark is gone. The photo's credit and source are on the option's own page.",
      as: "traveler",
      screenshot: true,
      caption: "Food, with the filled-in option",
      action: async ({ page }) => {
        await open(page, "/food");
        await openOptions(page);
        await centre(page.getByText(NAME).first());
      },
    },
    {
      id: "credit",
      lane: "result",
      label: "The credit is on the option",
      words: "Opening the option shows its photo with the credit, the source page and the date it was found.",
      screenshot: true,
      caption: "The option opened, with its photo credit",
      action: async ({ page }) => {
        await page.getByText(NAME).first().click();
        await page.getByText(/made-up sample image/).first().waitFor();
      },
    },
  ],
};
