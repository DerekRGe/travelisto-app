import sharp from "sharp";
import type { Flow } from "../flow";
import { centre, DAYS, open, openAddSheet } from "./helpers";

const BODY = "Grilled sardines in Alfama";
const CAPTION = "Lunch in Belém";

/** A picture made here, so no photo of anyone is needed: a flat colour with a lighter band, as a real PNG the phone can decode. */
const samplePicture = async (): Promise<Buffer> =>
  sharp({ create: { width: 640, height: 480, channels: 3, background: { r: 96, g: 138, b: 160 } } })
    .composite([{ input: { create: { width: 640, height: 160, channels: 3, background: { r: 214, g: 190, b: 140 } } }, top: 320, left: 0 }])
    .png()
    .toBuffer();

export const addPhoto: Flow = {
  id: "add-photo",
  title: "Adding your own photo",
  summary: "A traveler posts a photo, with a few words, to the trip's journal. It goes up under their name and the whole trip sees it. The routine has no part in this: it reads ideas, bookings and proposals, not the journal.",
  who: "A traveler, on the trip",
  steps: [
    {
      id: "open-photo",
      lane: "person",
      label: "Add, then Photo or note",
      words: "On the road the Add sheet puts Photo or note first. Choosing it opens the journal's composer, from any page.",
      as: "traveler",
      day: DAYS.onTrip,
      screenshot: true,
      caption: "The Add sheet on the trip",
      action: async ({ page }) => {
        await open(page, "/journal");
        await openAddSheet(page);
      },
    },
    {
      id: "pick-photo",
      lane: "person",
      label: "Chooses a photo and says a few words",
      words: "They choose a photo from the phone's camera roll (or take one now), write what happened and, if they like, describe the picture. A post needs a photo or a few words. The phone shrinks the photo before it is sent, and an unfinished post is kept if the page is closed.",
      screenshot: true,
      caption: "The journal composer, with a photo chosen",
      action: async ({ page }) => {
        await page.getByRole("dialog", { name: "Add" }).getByRole("button", { name: /^Photo/ }).click();
        await page.getByLabel("What happened?").fill(BODY);
        await page.getByLabel("Add photos").setInputFiles({ name: "quay.png", mimeType: "image/png", buffer: await samplePicture() });
        await page.getByLabel("Describe quay.png (optional)").fill(CAPTION);
      },
    },
    {
      id: "posted",
      lane: "app",
      label: "Posts it to the journal",
      words: "The app sends the photo and the words, and the post is at the top of the Journal under the traveler's name, with the photo and what they said about it. A box, Just the travelers, would keep it from family. With no signal it waits on the phone and sends when the signal is back.",
      screenshot: true,
      caption: "The Journal, with the new post",
      action: async ({ page }) => {
        await page.getByRole("button", { name: "Post", exact: true }).click();
        await open(page, "/journal");
        await centre(page.locator("article").filter({ hasText: BODY }).first());
        await page.getByRole("button", { name: new RegExp(`View full size: ${CAPTION}`) }).waitFor();
      },
    },
    {
      id: "family-sees",
      lane: "result",
      label: "The whole trip sees it",
      words: "A follower, who cannot add or change anything, sees the post and its photo in the Journal.",
      as: "follower",
      screenshot: true,
      caption: "The Journal, as a follower sees it",
      action: async ({ page }) => {
        await open(page, "/journal");
        await centre(page.locator("article").filter({ hasText: BODY }).first());
        await page.getByRole("button", { name: new RegExp(`View full size: ${CAPTION}`) }).waitFor();
      },
    },
  ],
};
