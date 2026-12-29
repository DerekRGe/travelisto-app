import { tripCurrencies, tripSettings } from "../../shared/trip-settings";
import { navWords } from "./navWords";
import { en as dates } from "../tripDates";

/** App chrome: navigation, sidebar and menu, search, error and 404 pages, shared building blocks. */
export const shell = {
  /** Nav entries, keyed by route group (app/nav.ts). */
  nav: {
    home: { label: navWords.nav.home, blurb: "Countdown, route and what needs doing" },
    itinerary: { label: navWords.nav.itinerary, blurb: `Day by day, ${dates.short(tripSettings().dates.start, tripSettings().dates.end)}` },
    bookings: { label: "Bookings", blurb: "What's booked and what's still to book" },
    documents: { label: navWords.nav.documents, blurb: "PDFs to read before we go and on the trip" },
    budget: { label: "Budget", blurb: `Estimates vs actuals, ${tripCurrencies().join(" / ")}` },
    spend: { label: navWords.nav.spend, blurb: "Who paid what, and who owes whom" },
    keepsake: { label: navWords.nav.keepsake, blurb: "The trip as it happened, to share or print" },
    journal: { label: navWords.nav.journal, blurb: "Experiences, food and hotels along the way" },
    decisions: { label: "Decisions", blurb: "Decision log, open questions, roadmap" },
    map: { label: navWords.nav.map, blurb: "Everything we've chosen, on one map" },
    destinations: { label: "Destinations", blurb: "City guides and the route" },
    hotels: { label: "Hotels", blurb: "Where we stay, city by city" },
    food: { label: "Food", blurb: "Restaurants, bakeries, must-try food" },
    experiences: { label: "Experiences and Events", blurb: "Tours, tickets, shows and activities" },
    shopping: { label: "Shopping", blurb: "Stores, markets and streets" },
    transport: { label: "Transport", blurb: "Flights, ferries and transfers" },
    culture: { label: "Culture", blurb: "Etiquette, local language, holidays" },
    sources: { label: "Sources", blurb: "TikToks, guides and benchmarks" },
    prepare: { label: navWords.nav.prepare, blurb: "Checklists and how-to guides" },
    backlog: { label: "Ideas", blurb: "Drop in TikToks, ideas and change requests" },
    approvals: { label: "Approvals", blurb: "Proposals waiting for answers" },
    people: { label: navWords.nav.people, blurb: "Who is on the trip, and who has been invited" },
    history: { label: navWords.nav.history, blurb: "Versions of the plan, who changed what, and rolling back" },
    look: { label: navWords.nav.look, blurb: "Colours, fonts and backdrop for everyone on the trip (owners)" },
    profile: { label: navWords.nav.profile, blurb: "What the group wants: interests, style, limits and resources" },
    editplan: { label: "Edit plan", blurb: "Change the plan and publish it" },
    settings: { label: navWords.nav.settings, blurb: "Display and language, notifications, this trip, help and account" },
  },
  /** Nav sections, keyed by section id. */
  sections: {
    trip: navWords.sections.trip,
    explore: navWords.sections.explore,
    prepare: navWords.sections.prepare,
    collaborate: navWords.sections.collaborate,
  },
  brand: tripSettings().shortName,
  brandDates: dates.long(tripSettings().dates.start, tripSettings().dates.end),
  skipToContent: "Skip to content",
  mainNav: "Main",
  sidebar: "Sidebar",
  /** The More hub (/more): everything that isn't a tab, grouped. */
  more: {
    title: navWords.more.title,
    lede: "Everything else in the app.",
    /** After the trip: Prepare, Ideas, Approvals and Edit plan, kept on one page. */
    pastPlanning: navWords.more.pastPlanning,
    pastLede: "What we prepared, suggested and approved before the trip, kept to read.",
    /** The More page's last group: Settings, Help, Feedback and All trips. */
    account: "Settings and help",
  },
  /** What each hub holds, said on its row in More and in search. */
  hubs: {
    trip: "Bookings, money, the journal and Together",
    explore: "The map, places to stay, food and things to do",
    past: "Prepare, Ideas, Approvals and Edit plan",
  },
  /** After the trip a planning page says what it holds now, not what there is to do on it (More, Trip, Past planning). */
  afterBlurbs: {
    "/bookings": "What was booked, with its tickets and confirmations",
    "/prepare": "The checklists and guides we used to get ready",
    "/backlog": "What everyone suggested for the trip",
    "/approvals": "What was proposed, and how the group answered",
    "/plan/edit": "Correct the plan so it matches what happened",
    "/documents": "What we read to get ready and on the way",
  },
  /** The sidebar's and More's two rows about the app itself. */
  help: navWords.help,
  feedback: navWords.feedback,
  feedbackHint: "Report a problem with the app or suggest an improvement",
  helpHint: "How to sign in, find your way round and get notifications",
  allTripsHint: "Leave this trip for the list of your trips",
  /**
   * Said once on Home when the trip's phase has moved the two middle tabs (the sidebar's two shortcuts on a laptop).
   * `a` and `b` are the two pages now up front, by their own names.
   */
  stageNote: {
    trip: (a: string, b: string) => `The trip has started, so ${a} and ${b} are now up front.`,
    after: (a: string, b: string) => `Welcome home. ${a} and ${b} are now up front.`,
    restPhone: (more: string) => `Everything else is in ${more}.`,
    restWide: (trip: string, explore: string) => `Everything else is under ${trip} and ${explore}.`,
    dismiss: "Got it",
  },
  sectionsNav: "Sections",
  menu: "Menu",
  settings: "Settings",
  /** The way out of the trip to every trip of the account, on the portal (roadmap U.3). */
  allTrips: "All trips",
  familyReadOnly: "Following this trip",
  connecting: "Connecting…",
  readOnly: "Read-only",
  signOut: "Sign out",
  signingOut: "Signing out…",
  signOutTraveler: "This phone forgets the plan, bookings, tickets and costs you saved, and any spends not sent yet. Maps and photos stay.",
  signOutUnsentPosts: (n: number) => (n === 1 ? "You also have 1 unsent journal post or draft. Signing out deletes it." : `You also have ${n} unsent journal posts or drafts. Signing out deletes them.`),
  signOutFamily: "To come back, sign in again with your email. A new code is emailed to you.",
  travelerRole: "Traveler",
  showPricesIn: "Show prices in",
  pricesHint: `Just for you. Prices are researched in ${tripSettings().money.localCurrency} (${tripSettings().money.localSymbol}) and converted at the planning rates.`,
  theme: "Appearance",
  themeNames: { system: "System", light: "Light", dark: "Dark" },
  /** The connection line at the top of each page (E2): offline, saved data, or sign in again. Changes still save on the phone. */
  status: {
    offline: "Offline.",
    stale: "Can't reach the server.",
    signedOut: "Your sign-in has run out.",
    savedAt: (ago: string) => `Showing what was saved ${ago}.`,
    waiting: (n: number) => (n === 1 ? "1 change waiting to send." : `${n} changes waiting to send.`),
    waitingSignIn: (n: number) => (n === 1 ? "1 change waits on this phone until you sign in." : `${n} changes wait on this phone until you sign in.`),
    savesHere: "Changes save on this phone and send when you're back.",
  },
  signIn: "Sign in",
  archivedBanner: "This trip is archived: you can read it, but nothing can be changed.",
  previewBanner: "Preview of a proposed change. It shows the live data but is read-only: nothing you do here is saved.",
  /** Route error page */
  error: {
    offlineTitle: "This page needs a connection",
    offlineBody: "It hasn't been saved for offline use yet. Try again when you have signal.",
    title: "Something went wrong",
    body: "Try reloading. If it keeps happening, let the trip owner know.",
    reload: "Reload",
    /** The id a person can quote to the trip owner, so they can find the error in the logs (docs/logging.md). */
    ref: (id: string) => `Ref: ${id}`,
  },
  notFound: {
    title: "This page isn't on the map",
    body: "It may have moved. Try searching for it, or start from home.",
    goHome: "Go home",
  },
  travelersOnly: {
    title: "Just for the travelers",
    body: `Bookings, costs and the planning tools stay with the travelers. The rest of the plan is all yours to read.`,
    seeItinerary: "See the days",
  },
  search: {
    placeholder: "Search places, hotels, dishes, days…",
    results: "Search results",
    resultCount: (n: number) => (n === 0 ? "No results" : n === 1 ? "1 result" : `${n} results`),
    today: "Today",
    nextUp: "Next up",
    /** Title of a day result with no title or city */
    day: "Day",
    noMatch: (q: string) => `Nothing matches “${q}”.`,
    typeToSearch: "Type to search the whole plan.",
    /** Empty-query shortcuts to pages that matter in this phase of the trip */
    goTo: "Go to",
    /** Under a result's title: what kind of thing it is. */
    kind: { document: "Document" },
  },
  /** Short button after a failed load (common.retry is the longer "Try again"). */
  retry: "Retry",
  dismiss: "Dismiss",
  loadFailed: "Couldn't load the plan. Check your connection and try again.",
  refreshFailed: "Couldn't refresh. Showing the last loaded version.",
  /** The travelers' part of the plan (budget, bookings, prices) didn't load; the rest of the plan did. */
  privateFailed: "Couldn't load costs and bookings. Check your connection and try again.",
  /** The travelers' part is from a different build than the rest of the plan (an older offline copy). */
  privateMismatch: "Costs and bookings may be out of date: they're from an older copy of the plan. Retry when you have signal.",
};
