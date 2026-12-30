import { tripSettings } from "../../shared/trip-settings";
import { en as dates } from "../tripDates";

/** Home (hero, quick actions, votes, needs action), the family welcome and the Family page. */
export const home = {
  quickActions: "Quick actions",
  dropIdeaBody: "A TikTok, restaurant, hotel or tour, or a change to the plan",
  forwardTitle: "Forward a booking",
  forwardTap: "Copy the address to send confirmations to",
  forwardOffline: "Forward the confirmation email and it's tracked automatically. The address is on Bookings.",
  forwardBody: "Email any confirmation here and it's tracked automatically.",
  copyAddress: (address: string) => `Copy ${address}`,

  /** Rows in "Waiting for you": proposals, then ballots by item kind. */
  voteGroups: {
    proposal: "Proposals to answer",
    destination: "Cities",
    hotel: "Hotels",
    experience: "Tours and experiences",
    restaurant: "Restaurants",
    shop: "Shopping",
    transport: "Transport",
    place: "Places",
  } as Record<string, string>,
  questionsTitle: "Questions about ideas",
  anyoneCanAnswer: "Anyone can answer",
  onlyYouSee: "Only you were asked",
  askEveryone: "Ask everyone",
  answered: "Answered, updating the plan",
  waitingAnswer: "Waiting for an answer",
  votesTitle: "Waiting for you",
  waitingVote: "Needs your answer",
  pickFor: (cities: string) => `Pick for ${cities}`,
  options: (n: number) => `${n} options`,
  fromIdeas: (n: number) => `${n} from the group's ideas`,
  srHotelCount: " cities to pick a hotel for",
  srVoteCount: " to answer",

  hero: {
    country: tripSettings().country,
    dates: dates.long(tripSettings().dates.start, tripSettings().dates.end),
    daysToGo: "days to go",
    dayOfTrip: "day of the trip",
    after: "Home again. What a trip.",
    noRoute: "The route shows here once cities are chosen.",
    inTransit: "In transit",
    today: "Today",
    nextUp: "Next up",
    dayPlan: "Day plan",
  },

  /** During the trip. */
  today: { title: "Today", next: "Next", tickets: "Tickets", directions: "Directions" },
  /** The trip-mode Home (post-trip A2): now and next, the rest of today, tomorrow's first stop. */
  trip: {
    label: "Now and next",
    now: "Now",
    next: "Next",
    then: "Then",
    tonight: "Tonight",
    noTime: "Any time",
    dayOf: (n: number, of: number) => `Day ${n} of ${of}`,
    went: "Went",
    nothingPlanned: "Nothing else planned today.",
    onThePlane: "On the plane tonight",
    /** On a night only some fly, those staying with no bed in the plan: where they are. */
    tonightIn: (place: string) => `In ${place}`,
    /** Another traveler's own journey today, apart from mine (or another group's stops on a split day). */
    othersToday: (who: string) => `${who} today`,
    restOfToday: "Rest of today",
    tomorrow: "Tomorrow",
    /** Tomorrow's row: its first and last stop, and where we sleep when the bed changes. */
    firstStop: (stop: string) => `First stop: ${stop}`,
    lastStop: (stop: string) => `Last stop: ${stop}`,
    sleepAt: (hotel: string) => `Sleep at ${hotel}`,
    states: { done: "Went", skipped: "Skipped", now: "Now", next: "Next" } as Partial<Record<string, string>>,
    ticket: "Booking reference",
    refFor: (who: string) => `${who}'s reference`,
    copyRef: (ref: string) => `Copy booking reference ${ref}`,
    refCopied: "Reference copied",
    openBooking: "Open the booking",
    departs: (time: string) => `Leaves ${time}`,
    journalNew: (n: number) => `${n} new in the journal`,
    /** One row instead of the planning calendar: how much is still open in Bookings, and the most urgent. */
    stillToBook: (n: number) => (n === 1 ? "1 thing still to book" : `${n} things still to book`),
    nextToBook: (title: string, detail: string) => `Next: ${title} · ${detail}`,
    route: "The route",
  },
  /** After the trip. */
  after: {
    label: "After the trip",
    settleUp: "Settle up",
    settleUpBody: "See who owes what from the trip",
    journalBody: "Everything we wrote along the way",
  },
  alsoHere: "Also here",

  /**
   * The Documents row on Home (roadmap F.7, docs/evidence/F.2/finding.md). Its title is the nav word. Line 1, only when something
   * changed since this person's last visit; line 2, the count and whether they are on this device (said only when it is known).
   */
  documents: {
    count: (n: number) => (n === 1 ? "1 document" : `${n} documents`),
    saved: (n: number): string => (n === 1 ? "saved on this device" : "all saved on this device"),
    notSaved: (n: number) => (n === 1 ? "1 not on this device yet" : `${n} not on this device yet`),
    newPart: (n: number) => `${n} new`,
    updatedPart: (n: number) => `${n} updated`,
    since: (a: string) => `${a} since your last visit`,
    sinceBoth: (a: string, b: string) => `${a} and ${b} since your last visit`,
    /** While planning, with none yet: how an owner first finds that documents exist. */
    invite: "Add a PDF for the group to read, like a packing list.",
  },

  /** Options planning help found on the trip's own sites to search, new for this person (components/home/NewInExplore.tsx). */
  newPlaces: {
    title: "New in Explore",
    kinds: {
      restaurant: (n: number) => (n === 1 ? "1 new place to eat" : `${n} new places to eat`),
      experience: (n: number) => (n === 1 ? "1 new thing to do" : `${n} new things to do`),
      shop: (n: number) => (n === 1 ? "1 new shop" : `${n} new shops`),
      hotel: (n: number) => (n === 1 ? "1 new place to stay" : `${n} new places to stay`),
    },
    /** One or two names, and how many more there are: "Corner Noodles, Quay Bakery and 2 more". */
    names: (names: string[], more: number) => (more > 0 ? `${names.join(", ")} and ${more} more` : names.join(" and ")),
    thisWeek: "found this week",
    lately: (days: number) => `found in the last ${days} days`,
    nudge: "React to the ones you'd like in the plan.",
  },

  routeMap: {
    route: "Route",
    nights: (n: number) => `${n} night${n === 1 ? "" : "s"}`,
    nightsShort: (n: number) => `${n}n`,
    /** The list of places on the route map we pass through without a night. */
    passingThrough: "Passing through",
    youAreHere: "you are here",
    nextStop: "next stop",
    openInItinerary: (stop: string) => `${stop}. Open in the itinerary`,
    now: "Now",
    next: "Next",
  },

  /** Family members' Home, and travelers' approvals of them. */
  welcome: {
    label: "Welcome",
    title: (name: string) => `Welcome, ${name}`,
    addedYou: (by: string) => `${by} added you, so you can follow along.`,
    followAlong: "You can follow along here.",
    whatsHere: " Every day of the trip, the cities, where we're staying and what we'll eat. We keep it up to date as we go.",
    whatsHereAfter: " Every day of the trip, the places, where we stayed, what we ate and what we wrote along the way.",
    private: `Bookings and costs stay with the travelers.`,
    seeItinerary: "See the days",
    gotIt: "Got it",
  },
  familyRequests: {
    title: "Family to approve",
    family: "Family",
    wantsToAdd: (by: string) => `${by} wants to add them. Only approve someone you know.`,
  },

  family: {
    lede: "People who can follow the plan, read only. They never see bookings, costs, our reactions or proposals.",
    needsConnection: "Family needs a connection",
    needsConnectionBody: "Adding and approving family works when you're online.",
    loadFailed: "Couldn't load the family list",
    waitingApproval: "Waiting for approval",
    canSignIn: "Can sign in",
    people: (n: number) => `${n} ${n === 1 ? "person" : "people"}`,
    nobody: "Nobody yet",
    nobodyBody: "Add someone above. Once another traveler approves them, they can sign in with that email.",
    history: "History",
    /** "Alex added Mum (…)" */
    events: { added: "added", approved: "approved", declined: "declined", edited: "edited", removed: "removed" },
    accessNotConnected: "Sign-in isn't connected yet, so approved people can't sign in until the trip owner finishes the setup.",
    accessError: "The last sign-in update didn't go through. It retries every few minutes; tell the trip owner if this stays.",
    nameAndEmail: "Add a name and an email.",
    added: (name: string) => `Added ${name}. Another traveler needs to approve them.`,
    addSomeone: "Add someone",
    addedByYouCount: (count: number, cap: number) => `${count} of ${cap} added by you`,
    name: "Name",
    namePlaceholder: "e.g. Mum",
    signInEmail: "Email they'll sign in with",
    emailPlaceholder: "name@example.com",
    language: "Language they'll see",
    full: (cap: number) => `You've added ${cap}, the most each of us can. Remove someone to add another.`,
    help: "Another traveler approves them, then they sign in with a code sent to this email.",
    helpAdmin: "You're the admin, so they can sign in right away with a code sent to this email.",
    addedNow: (name: string) => `Added ${name}. They can sign in now.`,
    invite: {
      title: (name: string) => `Send ${name} the invite`,
      lede: "It's ready in their language: the link, how to sign in, how to add it to the Home Screen, and where to get help.",
      pending: "They can't sign in until another traveler approves them. Send this after, or send it now and tell them to wait.",
      share: "Share",
      copy: "Copy",
      copied: "Copied",
      emailed: "We also emailed it to them.",
      show: "Invite message",
      showFor: (name: string) => `Invite message for ${name}`,
      close: "Done",
      shareFailed: "Couldn't open sharing. Use Copy instead.",
      loadFailed: "Couldn't load the invite.",
    },
    adding: "Adding…",
    addedBy: (who: string) => `Added by ${who}`,
    approvedBy: (who: string) => ` · approved by ${who}`,
    you: "you",
    waitingForOthers: ` · waiting for the other travelers to approve`,
    removeActive: (name: string) => `Remove ${name}? They're signed out straight away.`,
    removeQuestion: (name: string) => `Remove ${name}?`,
    removed: (name: string) => `Removed ${name}`,
    declined: (name: string) => `Declined ${name}`,
    canSignInNow: (name: string) => `${name} can sign in now`,
    decline: "Decline",
    declineQuestion: (name: string) => `Decline ${name}?`,
    approve: "Approve",
    removeName: (name: string) => `Remove ${name}`,
    savedEmail: "Saved. The new email needs approving again.",
    saved: "Saved",
    editTitle: (name: string) => `Edit ${name}`,
    email: "Email",
    emailChange: "A new email needs another traveler's approval, and the old one stops working.",
    /** Shown when the server can't be reached or answers without a sentence of its own. */
    unreachable: "Couldn't reach the server. Check your connection and try again.",
    failed: (status: number) => `Something went wrong (${status}). Try again.`,
  },
};
