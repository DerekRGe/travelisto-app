import { tripSettings } from "../../shared/trip-settings";
/** The Settings page (/settings, roadmap U.4). */
export const settings = {
  title: "Settings",
  /**
   * The four places Settings opens (roadmap D.16): each a page of its own on a phone, a panel beside the list on a laptop.
   * `blurb` is what search shows; the Settings list shows the current values instead.
   */
  sections: {
    display: { label: "Display & language", blurb: "Language, appearance, prices, the Add button" },
    notifications: { label: "Notifications", blurb: "What you're told about, and on which device" },
    trip: { label: "This trip", blurb: "People, trip look, languages, currencies, group rules, history" },
    account: { label: "Help & account", blurb: "Help, feedback, other trips, sign out" },
  },
  /** One short line under a destination that has no single current value. */
  tripSummaryOwner: "People, trip look, rules",
  tripSummaryTraveler: "People, trip profile, rules",
  accountSummary: "Help, feedback, sign out",
  /** Display & language: one group per place a choice is kept, named for it. */
  account: "Your account",
  accountFooter: "Follows you to every device you sign in on.",
  /** The release this app is (roadmap O.13), at the end of Help & account. */
  version: (v: string) => `Version ${v}`,
  device: "This device",
  deviceFooter: "Saved on this device only.",
  language: "Language",
  languageSync: {
    saving: "Saving to your account…",
    failed: "Changed on this device only. Couldn't save it to your account.",
  },
  appearance: "Appearance",
  pricesHint: `Converted from ${tripSettings().money.localCurrency} (${tripSettings().money.localSymbol}) at the planning rates.`,
  showAddButton: "Show the Add button",
  showAddButtonHint: "The round + at the top of the screen on a phone. With it off, add from the pages themselves: Ideas, Journal and Spend.",
  /** This trip: what everyone on the trip shares. */
  tripScope: "Shared by everyone on this trip.",
  pageBlurbs: {
    people: "Invitations and roles",
    look: "Colours, fonts and backdrop",
    profile: "Interests, style and limits",
    history: "Changes to the plan",
  },
  /** An owner's switch for the assistant on this trip (roadmap G.11), shown only where the host has one. */
  assistant: {
    title: "Planning help",
    label: (assistant: string) => `${assistant} helps with this trip`,
    footer: "When it's off, ideas, forwarded emails and bookings are added to the plan by hand. Nothing already done is lost.",
    saved: "Saved. The app is reloading.",
    failed: "That could not be saved. Try again when you are online.",
  },
  tripLanguages: "Languages for this trip",
  tripLanguagesFooter: "Everyone chooses their own language from these. Keep at least one.",
  tripLanguagesSave: "Save languages",
  tripLanguagesCancel: "Cancel",
  tripLanguagesSaved: "Languages saved. The app reloads to use them.",
  tripLanguagesFailed: "Couldn't save the languages. Nothing was changed.",
  tripCurrencies: "Currencies",
  tripCurrenciesFooter: "Everyone can show prices and enter amounts in these.",
  /** The family preview: a way to look, not a role. */
  previewFamily: "Preview family view",
  previewFamilyHint: "See what family followers see, on this device. Your role stays the same.",
  viewingAsFamily: "You're previewing the family view",
  backToMyView: "Exit preview",
  /** Settings → Group rules (src/shared/group-rules.ts): the trip administrator changes them; other travelers read them. */
  groupRules: {
    title: "Group rules",
    /** One row per rule: its name, and the choice in force beside it. Opened, each choice has one short line. */
    proposal: {
      name: "Proposals pass",
      options: {
        majority: { label: "With a majority", hint: "After 48 hours, if more of you approve than ask for changes. With no answers, it waits." },
        "no-objection": { label: "Unless someone objects", hint: "After 48 hours, unless someone asks for changes." },
        everyone: { label: "When everyone approves", hint: "Only once all of you approve. Otherwise it closes after 48 hours." },
      },
    },
    stops: {
      name: "Changing a day's stops",
      options: {
        any: { label: "Any trip day", hint: "Any of you, straight away. Days further ahead get a second look." },
        near: { label: "Today and tomorrow only", hint: "Later days go through a proposal until the trip starts." },
      },
    },
    afterTrip: {
      name: "After the trip",
      options: {
        locked: { label: "Locked for everyone", hint: "The days stay as the trip left them." },
        admin: { label: "Only the trip owner can edit", hint: "To put right what was missed on the road." },
      },
    },
    /** The same rule with the switch `past-days-open`: "admin" is the stored word for open (src/shared/group-rules.ts). */
    pastDays: {
      name: "Past days",
      options: {
        admin: { label: "Any of you can correct them", hint: "During the trip and after it, to show what really happened." },
        locked: { label: "Locked", hint: "Only the trip owner can change them." },
      },
    },
    adminFooter: "Changes apply to everyone on this trip. A proposal that has already closed keeps its result.",
    offline: "You're offline. Connect to change the group rules.",
    pending: "Not applied yet.",
    apply: "Apply changes",
    applying: "Applying…",
    saved: "Applied for everyone.",
    saveFailed: "Couldn't apply the changes. Nothing was changed. Try again.",
    readOnlyFooter: "The trip owner sets these rules.",
  },
};
