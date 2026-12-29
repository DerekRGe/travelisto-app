/**
 * "Send feedback" (roadmap U.7): the one form, in the portal and in every trip. Feedback is about the APP; a trip's Ideas are about the trip,
 * so the words never call it an idea for the trip. Nothing here names a trip, a place or a person.
 */
export const feedback = {
  /** The entry's name wherever it is offered: the account menu, Settings, the sidebar, the help page. */
  entry: "Send feedback",
  /** The keys that open the form from anywhere (shown on the help page and in Settings). */
  shortcutKeys: "Alt + Shift + F",
  /** The form's heading says what it is for: a problem with the app, or an improvement to it. */
  title: "Report a problem or suggest an improvement",
  intro: "Tell us what is wrong or what you'd like the app to do. This is about the app itself; to suggest something for a trip, use that trip's Ideas.",
  kind: "What kind of feedback?",
  kinds: { problem: "Something is wrong", idea: "An idea for the app" },
  /** The field's label follows the kind. */
  textLabel: { problem: "What happened?", idea: "What would you like?" },
  textHint: { problem: "What you were doing and what you saw. The first line becomes the title.", idea: "Say it in your own words. The first line becomes the title." },
  expectedLabel: "What did you expect instead?",
  optional: "optional",
  textRequired: "Write a few words about it, then send.",
  includePage: "Include the page I'm on",
  includePageHint: "Which page and, if a card is open, which item. Leave it off for feedback about the app in general.",
  /** The part that shows exactly what goes with the words. */
  sentTitle: "Sent with your words",
  sentLead: "Only this goes with what you wrote. Never your email address, your name, a booking reference or anything shown on the page.",
  rows: {
    area: "Area",
    route: "Page address",
    page: "Page",
    item: "Open item",
    version: "App version",
    language: "Language",
    role: "Your role here",
    device: "Device",
    browser: "Browser",
    width: "Screen width",
    connection: "Connection",
    time: "Time",
  },
  areas: { portal: "Travelisto", admin: "Admin", trip: "A trip" },
  roles: { owner: "Owner", traveler: "Traveler", follower: "Follower", none: "Not on a trip" },
  devices: { phone: "Phone", tablet: "Tablet", computer: "Computer" },
  languages: { en: "English", "es-MX": "Español (México)" },
  widthValue: (px: number) => `${px} px`,
  connection: { online: "Online", offline: "Offline" },
  send: "Send",
  sending: "Sending…",
  cancel: "Cancel",
  close: "Close",
  sentTitleDone: "Thank you",
  sentBody: "We got it. It goes to the people who look after the app.",
  keptBody: "Saved on this phone. It sends when you're back online.",
  limit: "You've sent a lot of feedback today. Try again tomorrow.",
  offline: "You're offline, so it can't be sent. Connect and try again.",
  failed: "Couldn't send it. Check your connection and try again. What you wrote is still here.",
  signedOut: "Sign in to send feedback.",
};
