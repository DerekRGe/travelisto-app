/**
 * Unavailable hours (issue 73; redesigned 2026-12-09): the day page's control, the hours page (/itinerary/hours), the form, the
 * owner's setting, and the words the itinerary calendar uses for them.
 * Nothing here names a trip or a person: names, times, zones and reasons are filled in at run time.
 */
export const availability = {
  title: "Unavailable hours",
  lede: "Hours someone can't join, such as work. Everyone on the trip sees them, and nobody has to approve them.",
  empty: "Nobody has marked any hours yet.",
  emptyBody: "Add the hours you can't join, such as work, so everyone can plan around them.",
  add: "Add hours",
  /** The day page's one control (date filled in). */
  dayAdd: "Add unavailable hours",
  dayAddLabel: (day: string) => `Add unavailable hours on ${day}`,
  /** The way to the hours page, from a day and from the itinerary. */
  allHours: "All unavailable hours",
  itineraryLink: (n: number) => (n === 0 ? "Unavailable hours" : `Unavailable hours (${n})`),
  /** A row: "Blair, 09:00–17:00". The word is there so the row does not rest on its look alone. */
  unavailable: "Unavailable",
  noReason: "No reason given",
  /** On a block someone else entered (a trip owner for a traveler). */
  addedBy: (name: string) => `added by ${name}`,
  edit: "Change",
  editLabel: (name: string, range: string) => `Change ${name}'s hours, ${range}`,
  remove: "Remove",
  removeLabel: (name: string, range: string) => `Remove ${name}'s hours, ${range}`,
  /** A day on the hours page: the link into that day's itinerary page. */
  openDay: (day: string) => `Open ${day}`,
  form: {
    addTitle: "Add unavailable hours",
    editTitle: (day: string) => `Change hours on ${day}`,
    person: "Whose hours",
    you: (name: string) => `${name} (you)`,
    days: "Days",
    daysHint: "Pick every day these hours apply to. Each day is saved on its own.",
    allDays: "Every trip day",
    clearDays: "Clear",
    day: "Day",
    start: "From",
    end: "Until",
    /** The zone line: hours are trip time (the app's word for the trip's own zone elsewhere). */
    zone: (zone: string) => `Times are trip time (${zone}).`,
    /** When the device is in another zone: the same hours on the person's own clock. */
    zoneHere: (range: string, zone: string) => `Where you are now (${zone}), that is ${range}.`,
    nextDay: "next day",
    dayBefore: "day before",
    reason: "Reason",
    reasonHint: "Optional. Everyone on the trip will read it.",
    reasonCount: (n: number, max: number) => `${n} of ${max}`,
    picks: "Quick picks",
    save: "Save hours",
    saveDays: (n: number) => (n === 1 ? "Save hours" : `Save for ${n} days`),
    saveChanges: "Save changes",
    daysProblem: "Choose at least one day.",
    startProblem: "Choose a start time.",
    endProblem: "Choose an end time.",
    orderProblem: "The end has to be after the start.",
  },
  /** The owner's switch in Settings, This trip. */
  setting: {
    title: "Unavailable hours",
    label: "Travelers mark hours they can't join",
    footer: "Such as work. Turned off, nobody sees them or can add them, and any hours already marked are kept for when it is turned on again.",
    saved: "Saved. The app is reloading.",
    failed: "That could not be saved. Try again when you are online.",
  },
  addedDays: (n: number) => (n === 1 ? "Hours added" : `Hours added to ${n} days`),
  /** The quick picks fill the reason box with these words; the person can change them. */
  picks: { work: "Work", event: "An event", commitment: "Another commitment" },
  added: "Hours added",
  changed: "Hours changed",
  removed: "Hours removed",
  /** The calendar view of the itinerary (/itinerary and the followers' Days page). */
  calendar: {
    view: "View",
    list: "List",
    calendar: "Calendar",
    heading: "Trip calendar",
    legend: "Dashed boxes are hours someone can't join.",
    anyTime: "Any time",
    nothingPlanned: "Nothing planned",
    openDay: (day: string) => `Open ${day}`,
    /** On a plan item: who can't be there. "Blair, Casey unavailable". */
    clash: (names: string) => `${names} unavailable`,
  },
};
