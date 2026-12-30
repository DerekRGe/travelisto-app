/**
 * What the app says where the host runs no assistant (`ASSISTANT=none`, roadmap G.9): each sentence that elsewhere promises the
 * assistant's work, saying instead who does it by hand. A screen picks these when `noAssistant()` (src/lib/assistant.ts) is true.
 * A new sentence that promises the assistant's work needs its pair here; byHand.test.ts fails on one that takes the assistant's name.
 */
import { groupOfThem } from "../count";

export const byHand = {
  waits: {
    idea: "Waiting for a trip owner",
    ideaBody: "This waits for a trip owner, who can add it to the plan in Edit plan. Everyone can still react to it.",
    passed: (days: number) => `Passed more than ${days} days ago, and it is not in the draft yet. A trip owner can make the change in Edit plan, then publish.`,
    booking: (name: string) => `${name}: there is a booking, but the plan does not show it as chosen. A trip owner can set the item to Chosen in Edit plan.`,
    cancelled: (name: string) => `${name}: this booking was cancelled, but the plan still shows it. A trip owner can change the item in Edit plan.`,
    /** Under a forwarded email. `action` is the button's own label. */
    email: (action: string) => `Add the booking yourself: open the item and choose "${action}".`,
  },
  reachesPlan: "Approving records your answer; the plan does not change yet. Once a proposal passes, a trip owner adds it to the draft, and everyone sees it when the draft is published.",
  /** Under "Drop an idea". */
  flow: "Drop an idea → everyone can react → a trip owner adds it to the plan.",
  approvals: {
    /** Four steps, like `collab.approvalsPage.steps`: the third is followed by the group's rules. */
    steps: [
      { title: "Drop an idea", body: "A TikTok, a restaurant, a hotel or a change, on the Ideas page." },
      { title: "Talk it over", body: "Everyone can react and comment there. A trip owner decides what goes further." },
      { title: "The group answers", body: "When a change is put up as a proposal, approve it, or ask for changes with a note." },
      { title: "It goes into the draft", body: "A trip owner adds it in Edit plan, and everyone sees it when the draft is published." },
    ],
    none: "A trip owner reads the group's ideas and changes the plan. A change put up as a proposal shows here for all of us to answer.",
    noneOwner: "Read the group's ideas on Ideas, and change the plan yourself in Edit plan. A change put up as a proposal shows here.",
    approvedAll: (n: number) => `Approved. That's ${groupOfThem(n)}: it passes. A trip owner adds it to the draft next.`,
    pickedAll: (title: string) => `That's everyone: ${title}. A trip owner adds it to the draft next.`,
    approvedToast: "Approved. It is not in the plan yet: add it in Edit plan, then publish.",
    approvedBy: (name: string) => `${name} approved it. A trip owner adds it to the draft next.`,
    approvedByOwner: "A trip owner approved it, and adds it to the draft next.",
  },
  suggest: {
    sent: "Suggestion sent. Everyone can see it on Ideas.",
    /** Follows the item's name in bold. */
    intro: ". Not keen? Say what you'd change. It goes to Ideas, where everyone can react, and a trip owner decides.",
    addIntro: ": what would you add? It goes to Ideas, where everyone can react, and a trip owner decides.",
  },
  forward: {
    short: "To keep a confirmation's files with the trip, forward the email to",
    shortPhone: "Keep its files: forward the email to",
    kept: (n: number) => (n === 1 ? "1 forwarded email" : `${n} forwarded emails`),
    noneBody: (address: string) => `Forward a confirmation email to ${address} to keep its files with the trip. Then add the booking yourself.`,
    forwardedBy: (user: string, ago: string) => `Forwarded by ${user} ${ago}`,
    home: "Email any confirmation here to keep its files with the trip. Then add the booking in Bookings.",
    dialog: (address: string) => `Send it to ${address} to keep its files with the trip. Then fill in the booking below.`,
    dialogNoAddress: "Fill in the booking below. You can add the confirmation as a file.",
    offline: "Needs a connection.",
  },
  firstStep: "Or fill in the trip profile first.",
  /** After a new trip is made. */
  newTripNext: "Open the trip and add the first places in Edit plan.",
  whereHint: "It shows with the event.",
  photo: "Nobody looks for photos on their own here. You can add your own.",
  /** The trip profile's sentences, laid over `profile` (src/lib/by-hand-profile.ts). */
  profile: {
    lede: "What the group wants from the trip, so whoever plans it can fit it to the group.",
    notesHelp: "It is kept with the trip, for whoever plans it.",
    resourcesLede: "Video playlists, blogs, articles and spreadsheets that help with the planning. More can be added later on the Trip profile page.",
    resourcesPanelLede: "Video playlists, blogs, articles and spreadsheets that help with the planning. Each one is saved as soon as you add it.",
    sourcesTitle: "Sites to look through",
    sourcesLede: "Sites worth a look for places and events on this trip: a city guide, a what's-on page, a listings magazine. Open one from here, and add what you like to Explore.",
    sourcesAddressHelp: "A site, or one section of it: example.org or example.org/eat.",
  },
};
