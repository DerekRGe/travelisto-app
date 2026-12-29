/**
 * The names of the app's tabs, sidebar groups and a few pages, in ONE place so the help page (src/portal/help-content.ts), which
 * cannot read a trip's catalogue, says exactly what the app's own tab bar and sidebar say. shell.ts and family.ts take their labels from here.
 * Nothing here names a trip, a place or a person.
 */
export const navWords = {
  /** Nav entries by route group (app/nav.ts): the ones the help page names. */
  nav: {
    home: "Home",
    itinerary: "Days",
    journal: "Journal",
    keepsake: "Keepsake",
    map: "Map",
    spend: "Spend",
    prepare: "Prepare",
    settings: "Settings",
    people: "People",
    look: "Trip look",
    profile: "Trip profile",
    history: "History",
    documents: "Documents",
  },
  /** Nav sections and sidebar groups. */
  sections: {
    trip: "Trip",
    explore: "Explore",
    prepare: "Prepare",
    collaborate: "Together",
  },
  more: {
    title: "More",
    /** After the trip: Prepare, Ideas, Approvals and Edit plan, on one page. Not an archived trip: that is a trip nobody can change. */
    pastPlanning: "Past planning",
  },
  /** The followers' name for Home. */
  now: "Now",
  /** The app's feedback form, as the sidebar and More name it (the form is about the app, never the trip). */
  feedback: "Feedback",
  /** The help page. */
  help: "Help",
};
