import { navWords } from "./navWords";

/** The Prepare section: the hub (/prepare), All tasks, New tips, topic pages, the task sheet and Save for offline. */
export const prepare = {
  noGuides: "Nothing to prepare yet",
  noGuidesBody: "Tasks and guides will show up here soon.",

  // Hub
  /** "28 days to go" */
  daysToGo: (n: number) => (n === 1 ? "1 day to go" : `${n} days to go`),
  /** Nothing in Prepare names a kind of transport (roadmap D.8, S-F6): the trip may start by train, car or ferry. */
  leaveToday: "We leave today",
  daysSince: (n: number) => `${n} days since we left`,
  /** The list of what is left before the trip (roadmap D.8) */
  beforeGo: "Before we go",
  /** Once the trip has started: what can still be done, and (closed) what was left from before it. */
  stillLeft: "Still to do",
  beforeTrip: "Before the trip",
  /** Its lede: "6 things left before Tue 9 Feb" */
  leftBefore: (n: number, date: string) => (n === 1 ? `1 thing left before ${date}` : `${n} things left before ${date}`),
  /** Under Home's first rows: the rest are on Prepare */
  seeAllLeft: (n: number) => `See all (${n})`,
  seeAll: "See all tasks",
  signInTitle: "Sign in to tick tasks",
  signInBody: "You're offline or not signed in, so ticks are read-only for now.",
  progress: "Progress on tasks open so far",
  /** Each person's progress in words, not rings (W-F25): "Blair: 6 of 10 done" */
  doneOf: (name: string, n: number, total: number) => `${name}: ${n} of ${total} done`,
  topics: "Topics",
  newTips: "New tips",

  // Topic labels (keys are the topic ids in data/prep-tasks.csv)
  topic: {
    entry: "Entry & arrival",
    apps: "Apps",
    money: "Money",
    phone: "Phone & internet",
    health: "Health & insurance",
    packing: "Packing",
    around: "Getting around",
    bookings: "Bookings & plans",
  } as Record<string, string>,

  // Tile status lines
  tile: {
    overdue: (n: number) => `${n} overdue`,
    toDo: (n: number) => `${n} to do`,
    opens: (date: string) => `Opens ${date}`,
    done: "Done",
    tips: (n: number) => `${n} tips`,
    toPack: (n: number) => `${n} to pack`,
    toBook: (n: number) => `${n} to book`,
    newCount: (n: number) => `${n} new`,
  },

  // Task rows and the sheet
  minutes: (n: number) => `${n} min`,
  dueBy: (date: string) => `by ${date}`,
  opensOn: (date: string) => `opens ${date}`,
  /** A task any one of us can do for everyone (W-F24) */
  forGroup: "anyone can do this one",
  forOnly: (names: string) => `${names} only`,
  markDone: (text: string) => `Mark done: ${text}`,
  ticked: (text: string) => `Ticked: ${text}`,
  undo: "Undo",
  /** names is already joined: "Blair and Casey" */
  doneBy: (names: string) => `Done by ${names}`,
  why: "Why",
  how: "How",
  who: "Done",
  nobodyYet: "Nobody yet",
  stillToDo: (names: string) => `Still to do: ${names}`,
  groupNote: "One tick counts for everyone.",
  done: "Done",
  doneUndo: "Done · tap to undo",
  markDoneButton: "Mark done",
  openLink: "Open",
  // A task that books plan items (flights, car hire, places to stay, dinners): the sheet lists them as the plan has them now.
  inPlan: "In the plan",
  booked: "Booked",
  toBook: "To book",
  bookedOf: (n: number, total: number) => `${n} of ${total} booked`,
  bookedNote: "Booked, so this is done for everyone.",
  /** A car hire, named by where we pick it up: "Rental car: Midhaven → Faraway" */
  planCar: (where: string) => `Rental car: ${where}`,
  fromGuide: (topic: string) => `${topic} guide`,

  // All tasks
  allTasks: "All tasks",
  allTasksLede: "Everything to do before we leave and when we arrive.",
  mineTab: "Mine",
  everyoneTab: "Everyone",
  allTopics: "All",
  group: {
    overdue: "Overdue",
    thisWeek: (date: string) => `This week · to ${date}`,
    week: (date: string) => `Week of ${date}`,
    dayBefore: (date: string) => `Day before · ${date}`,
    arrival: "When we arrive",
    anytime: "Anytime",
  },
  doneCountOf: (n: number, total: number) => `${n} of ${total} done`,
  laterFolded: (n: number) => `Later (${n})`,
  doneFolded: (n: number) => `Done (${n})`,
  noTasks: "No tasks here",

  // "Not needed" and "No deadline" (the task sheet), for everyone or just me
  skip: "Not needed",
  undated: "No deadline",
  /** The scope question under either action: "Not needed for…" */
  scopeFor: (action: string) => `${action} for…`,
  justMe: "Just me",
  everyone: "Everyone",
  /** State line: "Not needed for everyone", "No deadline for you" */
  stateForEveryone: (state: string) => `${state} for everyone`,
  stateForYou: (state: string) => `${state} for you`,
  /** Toasts */
  skipped: (text: string) => `Not needed: ${text}`,
  undatedDone: (text: string) => `No deadline: ${text}`,
  restored: "Back on the list",
  /** Inline row menu (G3) */
  putBack: "Put back on the list",
  rowMenu: (title: string) => `More for ${title}`,
  /** "3 days overdue · was due 14 Oct" */
  overdueDays: (n: number, date: string) => `${n === 1 ? "1 day" : `${n} days`} overdue · was due ${date}`,
  tripOver: "The trip is over. This is kept for next time.",
  notNeededHere: "Not needed",
  notNeededFolded: (n: number) => `Not needed (${n})`,
  /** On the Everyone view: someone marked it not needed for themselves */
  skippedBy: (names: string) => `Not needed for ${names}`,

  // Add a task (in the app; shows for the group at once)
  addTask: "Add a task",
  addTaskTitle: "Add a task",
  addTaskBody: "It shows up straight away. Keep it short.",
  taskTitle: "What needs doing?",
  taskTitlePlaceholder: "e.g. Buy a power bank under 100 Wh",
  taskTopic: "Topic",
  taskDue: "Due by (optional)",
  whoGroup: "One of us, for the group",
  whoMe: "Just me",
  whoMeNote: "Only you see it.",

  // Who a task is for: everyone, or named travelers (the same words as a document's "Who it's for")
  whoFor: "Who it's for",
  whoAll: "All the travelers",
  whoSome: "Only some travelers",
  whoSomeHelp: "Each of them ticks it for themselves. Everyone else still sees it, with their names on it.",
  whoNobody: "Tick at least one traveler, or choose another answer.",
  /** A traveler's own name in the list: "Blair (you)" */
  you: (name: string) => `${name} (you)`,
  whoChange: "Change",
  whoSaved: "Saved who it's for",
  /** Under a task that is for other people, where Mark done would be. names is already joined: "Blair and Casey" */
  notYours: (names: string) => `This one is for ${names}, so there is nothing for you to tick.`,
  addTaskButton: "Add task",
  taskAdded: "Task added",
  /** "Added by Casey" */
  addedBy: (name: string) => `Added by ${name}`,
  addedByYou: "Added by you",
  removeTask: "Remove task",
  taskRemoved: "Task removed",
  confirmRemove: "Remove this task?",

  // Topic page
  tldr: "In 30 seconds",
  yourTasks: "Your tasks",
  /** A topic page's documents with that topic (roadmap F.7), between Your tasks and the tips. The nav word. */
  documents: navWords.nav.documents,
  tips: "Tips",
  showThis: "Show this",
  fullGuide: "Full guide and sources",
  packingList: "Packing list",
  kind: { do: "Do", avoid: "Avoid", know: "Good to know", phrase: "Phrase", fix: "If it goes wrong" } as Record<string, string>,
  newTag: "New",
  source: {
    official: "Official",
    research: "Our research",
    blog: "Blog",
    tiktok: "TikTok",
    instagram: "Instagram",
    youtube: "YouTube",
    group: "From the group",
  } as Record<string, string>,
  /** "TikTok · from Blair" */
  sourceFrom: (source: string, who: string) => `${source} · from ${who}`,
  checkedOn: (date: string) => `checked ${date}`,
  steps: (n: number) => `${n} steps`,
  copy: "Copy",
  copied: "Copied",

  // New tips
  tipsTitle: "Tips",
  tipsLede: "Short tips for each topic, newest first.",
  noTips: "No tips yet",

  // Save for offline
  offline: {
    notSaved: "Not saved on this device yet",
    label: "Save for offline",
    title: "Save the trip for offline",
    body: (places: number) =>
      `Downloads the plan, addresses, documents and the maps around all ${places} places, so they work with no signal. Do it on Wi-Fi before we leave, and again after big changes. Add the app to your home screen so your phone keeps it.`,
    /** "Saved 5m ago" (the time comes from timeAgo) */
    saved: (ago: string) => `Saved ${ago}`,
    aboutMb: (mb: number) => ` · about ${mb} MB on this phone`,
    ticketsKept: " · tickets kept",
    keepTickets: "Also keep our tickets on this phone",
    ticketFiles: (n: number) => `${n} ticket file${n === 1 ? "" : "s"}. They're private, so only do this on your own phone.`,
    saving: "Saving for offline",
    progress: (done: number, total: number) => `${done} of ${total}`,
    stop: "Stop",
    keep: "Keep",
    confirmTickets: "Remove the tickets from this phone?",
    confirmAllWithTickets: "Remove the plan, maps and tickets from this phone?",
    confirmAll: "Remove the plan and maps from this phone?",
    update: "Update offline copy",
    save: (mb: number) => `Save for offline (about ${mb} MB)`,
    removeCopy: "Remove offline copy",
    removeTickets: "Remove tickets from this phone",
    notReady: "Reload the page once, then try again (the offline helper starts on the second visit).",
    savedSomeFailed: (n: number) => `Saved, but ${n} pieces didn't download. Try again on better Wi-Fi.`,
    savedWithTickets: "Saved. The plan, maps and tickets now work offline.",
    savedDone: "Saved. The plan and maps now work offline.",
    noSpace: "Not enough free space on this phone. Free up some storage, then try again.",
    failed: "Couldn't finish. Check your connection and try again.",
    removedAll: "Removed. Nothing from the trip is kept on this phone now.",
    removedTickets: "Tickets removed from this phone.",
    removeFailed: "Couldn't remove it. Try again.",
    /** A save checked against the phone: some files didn't make it (ago from timeAgo) */
    statusPartial: (ago: string, missing: number, total: number) => `Saved ${ago}, but ${missing} of ${total} files are missing, so some maps or pages may not open offline.`,
    statusInterrupted: (ago: string) => `The last save (${ago}) didn't finish. Some maps or pages may not open offline.`,
    statusFailed: (ago: string) => `The last save (${ago}) didn't work. Nothing new is saved for offline yet.`,
    unverified: (ago: string) => `Saved ${ago}, before the app checked saves. Update it once to check every file.`,
    missingGroups: (list: string) => `Missing: ${list}.`,
    retryMissing: "Retry missing",
    tryAgain: "Try saving again",
    /** What each kind of missing file is, in "Missing: …" */
    groups: {
      content: "the plan",
      private: "costs and bookings",
      tickets: "tickets",
      documents: "documents",
      tiles: "parts of the map",
      styles: "map styles",
      sprites: "map icons",
      glyphs: "map labels",
      tilejson: "map index",
      photos: "photos",
    },
  },
};
