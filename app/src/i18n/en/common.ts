/** Words used all over the app. Area-specific text goes in that area's file. */
export const common = {
  save: "Save",
  saving: "Saving…",
  cancel: "Cancel",
  close: "Close",
  /** Asked before a sheet with unsaved edits closes. */
  discardChanges: "Discard changes?",
  keepEditing: "Keep editing",
  discard: "Discard",
  undo: "Undo",
  /** What stands in for a person the plan names but nobody on the trip knows (never shown as an id). */
  someone: "someone",
  /** The trip's assistant (src/lib/assistant.ts), in the sheet its name opens. */
  assistant: {
    title: (name: string) => `Who is ${name}?`,
    who: (name: string, ai?: { product: string; maker: string }) => `${name} is the trip's assistant. It is ${ai ? `${ai.product}, an AI made by ${ai.maker},` : "an AI"} working for this trip.`,
    what: "It reads new ideas, links, booking emails and comments, looks things up, and adds what fits to the plan. When it isn't sure, it asks the group a question.",
    owner: "Small changes go straight into the plan. Big ones wait for the trip's owner to approve them.",
  },
  /** A form came back filled with what was typed before a reload. */
  draftRestored: "We kept what you'd typed",
  /** Above the list of problems after a failed save. */
  fixThese: (n: number) => `Fix these ${n} first:`,
  /** After a photo's credit: we always resize and crop, and its licence wants that said. */
  photoAdapted: "resized and cropped",
  photoCredits: (n: number): string => (n === 1 ? "Photo credit" : "Photo credits"),
  /** The credit of a photo a traveler uploaded (roadmap O.9): who took it. */
  photoUploadedBy: (name: string): string => `Photo: ${name}`,
  /** A place's photo on its sheet: tap it for its credit, and to ask for another one (src/components/PlacePhoto.tsx). */
  photoRequest: {
    open: (name: string): string => `Photo of ${name}: credit and options`,
    title: "Photo",
    source: "See where this photo came from",
    noCredit: "No credit is recorded for this photo.",
    request: "Request a new photo",
    requestFirst: "Request a photo",
    reasonLabel: "What is wrong with this one? (optional)",
    reasonLabelFirst: "What should it show? (optional)",
    reasonHint: "Wrong place, not appealing…",
    send: "Send request",
    /** Shown on the photo, and where a photo would be. */
    requested: "A new photo has been requested",
    requestedFirst: "A photo has been requested",
    byYou: "You asked for this.",
    by: (name: string): string => `${name} asked for this.`,
    reasonGiven: (reason: string): string => `“${reason}”`,
    nextRun: "A different photo is looked for the next time the plan is updated.",
    cancel: "Cancel request",
    sent: "Photo requested",
    cancelled: "Request cancelled",
    kept: "A new photo was requested, and no better one was found.",
    /** The Worker closed the request after a week with no routine run (worker/routine-waits.ts, roadmap O.10g). */
    keptTimedOut: "A new photo was requested. Nobody has been able to look for another in a week, so this one stays. You can add your own photo.",
    keptWith: (note: string): string => `A new photo was requested, and this one was kept: ${note}`,
    replaced: "This photo replaced an earlier one after a request.",
    /** Adding a photo you took yourself (roadmap O.9). */
    upload: "Add your own photo",
    uploadHint: "A photo you took of this place. The group sees it straight away, credited to you.",
    uploading: "Adding your photo…",
    uploaded: "Photo added",
    uploadFailed: "The photo couldn't be added. Check the connection and try again.",
    unreadable: "This photo can't be read. Try another one.",
  },
  back: "Back",
  delete: "Delete",
  remove: "Remove",
  edit: "Edit",
  add: "Add",
  done: "Done",
  send: "Send",
  retry: "Try again",
  aboutPage: "About this page",
  loading: "Loading…",
  search: "Search",
  showMore: "Show more",
  showLess: "Show less",
  open: "Open",
  yes: "Yes",
  no: "No",
  or: "or",
  you: "You",
  /** Tap to translate what someone wrote. */
  translate: "Translate",
  translating: "Translating…",
  seeOriginal: "See original",
  translateFailed: "Couldn't translate that. Try again when you're online.",
  translateRefused: "This one can't be translated without changing a time, price or number. The original is still here.",
  /** "Blair, Casey and Alex" */
  list: (names: string[]) => (names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`),
  /** Status words for days and plan items (data stays in English ids). */
  status: {
    idea: "Idea",
    planned: "Planned",
    booked: "Booked",
    confirmed: "Confirmed",
    // Items show four states: Idea · Shortlist · Chosen · Not going (booked items read Chosen, with the ticket mark).
    suggested: "Idea",
    shortlisted: "Shortlist",
    chosen: "Chosen",
    rejected: "Not going",
    pending: "Pending",
    done: "Done",
  } as Record<string, string>,
  /**
   * The one action for each thing left to do, with one name wherever the item appears (roadmap D.8): a task's tick box, a
   * booking's "I booked this" (it opens the booking form) and a payment's "Mark as paid" (it records a payment; nothing is
   * paid through the app).
   */
  act: {
    done: "Done",
    booked: "I booked this",
    paid: "Mark as paid",
  },
  /** The one status part (components/ItemState.tsx): a mark and these words, the same size in every list. */
  state: {
    idea: "Idea",
    shortlisted: "Shortlist",
    chosen: "Chosen",
    toDo: "To do",
    toBook: "To book",
    /** The same once the trip has started: a fact, not a deadline. */
    notBooked: "Not booked yet",
    /** Someone is on it: "Alex is booking" */
    booking: (name: string) => `${name} is booking`,
    youBooking: "You're booking",
    nobody: "Nobody yet",
    eachOwn: "Each books their own",
    late: (n: number) => (n === 1 ? "1 day late" : `${n} days late`),
    done: "Done",
    booked: "Booked",
    paid: "Paid",
    /** Expected, not spent: "€790 to pay" */
    toPay: (amount: string) => `${amount} to pay`,
    rejected: "Not going",
  },
  /** A row's one date that says when to act, then what that date is for (roadmap D.8, W-F11): never a count of days alone. */
  when: {
    due: (date: string) => `Due ${date}`,
    bookBy: (date: string) => `Book by ${date}`,
    opens: (date: string) => `Opens ${date}`,
    openNow: "Open now",
    bookBefore: (date: string) => `Book before ${date}`,
    payBy: (date: string) => `Pay by ${date}`,
    payAt: (date: string) => `Pay at check-in, ${date}`,
    payOn: (date: string) => `Pay on ${date}`,
    payLater: "Pay later",
    checkIn: (date: string) => `Check-in ${date}`,
    travel: (date: string) => `Travel ${date}`,
    day: (date: string) => `On ${date}`,
    youPay: "You pay",
    anyOne: "Any one of us",
  },
  dates: {
    weekdays: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
    months: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
    today: "today",
    tomorrow: "tomorrow",
    yesterday: "yesterday",
    inDays: (n: number) => `in ${n} days`,
    daysAgo: (n: number) => `${n} days ago`,
    justNow: "just now",
    minutesAgo: (n: number) => `${n}m ago`,
    hoursAgo: (n: number) => `${n}h ago`,
    shortDaysAgo: (n: number) => `${n}d ago`,
    /** "Sun 8 Nov" */
    day: (weekday: string, d: number, month: string) => `${weekday} ${d} ${month}`,
    /** "8 Nov" */
    date: (d: number, month: string) => `${d} ${month}`,
    dayN: (n: number) => `Day ${n}`,
  },
};
