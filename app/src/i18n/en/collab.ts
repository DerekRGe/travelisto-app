import type { BacklogStatus, BacklogType } from "../../shared/api";
import { tripSettings } from "../../shared/trip-settings";
import { en as dates } from "../tripDates";
import { groupOfThem, groupOfYou } from "../count";

/** Ideas (backlog), proposals and approvals, comments, votes, tickets and forwarded booking emails. */
export const collab = {
  /** Idea types: data stays the English id, only the label is looked up. */
  types: {
    tiktok: { label: "TikTok", hint: "A video with a place, dish or tip" },
    idea: { label: "Idea", hint: "Anything we should consider" },
    restaurant: { label: "Restaurant", hint: "A place to eat" },
    hotel: { label: "Hotel", hint: "A place to stay" },
    experience: { label: "Experience", hint: "Tour, show, ticket, activity" },
    shopping: { label: "Shopping", hint: "A store, market or street" },
    change: { label: "Change", hint: "Swap, move or drop something" },
    other: { label: "Other", hint: "Anything else" },
    link: { label: "Link", hint: "A post or page to look at" },
  } as Record<BacklogType, { label: string; hint: string }>,
  /** Plain-language labels for the stored idea statuses. */
  statuses: {
    new: "New",
    triaging: "Being added to the plan",
    question: "Question for the group",
    "needs-local": "Waiting to be watched",
    "needs-owner": "Waiting for the trip owner",
    "in-changeset": "Waiting for answers",
    accepted: "In the plan",
    done: "In the plan",
    declined: "Not this time",
  } as Record<BacklogStatus, string>,
  /**
   * Work that waits for the assistant, said out loud once it has waited a while (roadmap O.10g; days in src/shared/waits.ts), with what
   * a person can do by hand. The assistant is named by the caller (src/lib/assistant.ts), never here.
   */
  waits: {
    /** A new idea over a day old: the word beside "New". */
    idea: (assistant: string) => `Waiting for ${assistant}`,
    ideaBody: (assistant: string) => `${assistant} has not read this yet. Everyone can still react to it, and the owner can add it to the plan in Edit plan.`,
    /** A proposal that passed more than `days` days ago and is not in the draft. */
    passed: (assistant: string, days: number) => `Passed more than ${days} days ago, and ${assistant} has not added it to the draft yet. A trip owner can make the change by hand in Edit plan, then publish.`,
    /** A booking made in the app that the plan does not follow yet. */
    booking: (assistant: string, name: string) => `${name}: ${assistant} has not lined the plan up with this booking yet. A trip owner can set the item to Chosen in Edit plan.`,
    /** A booking cancelled or replaced that the plan still shows as chosen. */
    cancelled: (assistant: string, name: string) => `${name}: this booking was cancelled, but the plan still shows it. ${assistant} has not taken it out yet. A trip owner can change the item in Edit plan.`,
    bookingsTitle: "Waiting for the plan to catch up",
    /** A forwarded email over `days` days old that nobody has read. */
    email: (assistant: string, action: string) => `Waiting to be read. ${assistant} has not read this email yet. You can add the booking yourself: open the item and choose "${action}".`,
  },
  /** The three states an idea shows: every open stage is "Open". */
  ideaStates: { open: "Open", "in-plan": "In the plan", "not-this-time": "Not this time" },
  /**
   * What approving does and when anyone sees it: ONE sentence, shown on Approvals (components/collab/ReachesPlan.tsx; Edit plan shows no proposal, so it does not, Q.22). It matches the Worker: an answer is only recorded (worker/approvals), the assistant applies a passed proposal to the
   * draft, and readers see it when the draft is published (worker/plan/approval-reaches-plan.test.ts pins this).
   */
  reachesPlan: (assistant: string) => `Approving records your answer; the plan does not change yet. Once a proposal passes, ${assistant} adds it to the draft, and everyone sees it when the draft is published.`,
  /** The same sentence under PROPOSAL_PASS_RULE "majority". */
  flowTip: "What happens to an idea",
  flowMajority: "Drop an idea → it becomes a proposal → it goes into the draft when more of us approve than ask for changes.",
  flow: "Drop an idea → it becomes a proposal → it goes into the draft unless someone asks for changes.",
  /** The same sentence under the group rule "everyone". */
  flowEveryone: "Drop an idea → it becomes a proposal → it goes into the draft once all of us approve.",
  /** Titles nobody had to type: "TikTok from Blair", "Link from Casey (trip.com)". */
  derivedTitle: (what: string, who?: string) => (who ? `${what} from ${who}` : what),
  derivedLinkTitle: (host: string, who?: string) => (who ? `Link from ${who} (${host})` : `Link (${host})`),

  composer: {
    title: "Drop an idea",
    placeholder: "Paste a link or describe an idea",
    adding: "Adding…",
    emptyError: "Paste a link or write a few words first.",
    count: (n: number, max: number) => `${n} of ${max} characters`,
    atLimit: (max: number) => `That is the limit of ${max} characters. Add the rest as a second idea.`,
    dateError: `Pick a day from ${dates.day(tripSettings().dates.windowStart)} to ${dates.day(tripSettings().dates.end)}.`,
    /** The trip's state has not loaded: nothing is known about who does the work, so nothing is said. */
    addedOnly: "Added.",
    addedAuto: "Added. It'll be worked into the plan within about half an hour.",
    addedScheduled: (assistant: string) => `Added. It'll be worked into the plan the next time ${assistant} checks the trip.`,
    addedManual: "Added. The trip owner will work it into the plan.",
    city: "City",
    day: "Day",
    dayRange: `(${dates.short(tripSettings().dates.windowStart, tripSettings().dates.end)})`,
    aboutPlan: "About something already in the plan?",
    paused: "You're offline or signed out, so adding is paused. It comes back when you reconnect.",
    addDetails: "Add details",
    detailDay: "day",
    detailItem: "linked item",
  },

  card: {
    about: "About",
    aboutSomething: "About something in the plan",
    voteOnProposal: "Answer the proposal",
    seeProposal: "See the proposal",
    notThisTime: "Not this time: ",
    noteBy: (name: string) => `Written by ${name}`,
    noNote: "The trip owner didn't leave a note.",
    waitingOwner: "Waiting for the trip owner: ",
    biggerChange: "This one is a bigger change, so the trip owner will decide.",
    question: "Question for the group: ",
    tellMore: "Can you tell us a bit more about this one?",
    answeredBy: (names: string) => `Answered by ${names}. The plan updates in about 15 minutes.`,
    anyoneCanAnswer: "Anyone can answer in the comments below. The plan updates about 15 minutes later.",
    sharerAnswer: "This question is for whoever added the idea. Answer in the comments below, or ask everyone. The plan updates about 15 minutes after an answer.",
    /** The same three where no change wakes the assistant, so no time is promised; one of the `nextRun` lines follows them when it runs on a schedule. */
    answeredByLater: (names: string) => `Answered by ${names}.`,
    anyoneCanAnswerLater: "Anyone can answer in the comments below.",
    sharerAnswerLater: "This question is for whoever added the idea. Answer in the comments below, or ask everyone.",
    nextRun: (assistant: string) => `The plan updates the next time ${assistant} checks the trip.`,
    nextRunAfterAnswer: (assistant: string) => `Once someone answers, the plan updates the next time ${assistant} checks the trip.`,
    sharerAsked: (name: string) => `Asked of ${name} first.`,
    askEveryone: "Ask everyone",
    waitingComputer: "Waiting to be watched: ",
    tiktokBlocked: "Videos are usually read within a day. What it shows is added to the plan then.",
    tiktokBlockedLater: "What it shows is added to the plan once it has been watched.",
    addedToPlan: "Added to the plan",
    comments: (n: number): string => (n === 1 ? "comment" : "comments"),
    answer: "Answer",
    comment: "Comment",
    keep: "Keep",
  },

  /** When it closes (components/collab/closeWhen.ts). */
  close: {
    byToday: (time: string) => `by ${time} today`,
    atToday: (time: string) => `at ${time} today`,
    byTomorrow: (time: string) => `by ${time} tomorrow`,
    atTomorrow: (time: string) => `at ${time} tomorrow`,
    byEndToday: `by the end of today (${tripSettings().country} time)`,
    atEndToday: `at the end of today (${tripSettings().country} time)`,
    byEnd: (day: string) => `by the end of ${day} (${tripSettings().country} time)`,
    atEnd: (day: string) => `at the end of ${day} (${tripSettings().country} time)`,
    byDate: (day: string) => `by ${day}`,
    atDate: (day: string) => `on ${day}`,
  },

  approval: {
    inPlan: "In the plan",
    /** A proposal that passed and is not in the plan yet: the assistant adds it to the draft next (reachesPlan). */
    passedBadge: "Passed",
    changesRequested: "Changes requested",
    approvedOf: (approved: number, total: number) => `${approved} of ${total} approved`,
    approvedWaiting: (names: string) => `Approved. Waiting on ${names}.`,
    approvedAll: (n: number) => `Approved. That's ${groupOfThem(n)}: it passes. It reaches the draft next, and the plan when the draft is published.`,
    noteSent: "Sent. The trip owner will see your note.",
    proposal: (date: string) => `Proposal · ${date}`,
    /** The author of a proposal: the person's name, or the assistant's (which the card makes tappable). */
    proposedBy: (name: string) => `${name} proposed this`,
    /** An id nobody on the trip knows (someone who left, or a name the roster lost). */
    proposedBySomeone: "Someone proposed this",
    inPlanSince: (date: string) => `In the plan since ${date}. It's logged in Decisions.`,
    votes: "Answers",
    approved: "approved",
    wantsChanges: "wants changes",
    waiting: "waiting",
    reconnect: "Reconnect to answer",
    offline: "You're offline or signed out. Answering comes back when you reconnect.",
    whatShouldChange: "What should change?",
    notePlaceholder: "e.g. I'd rather keep the Dunemouth place near the lake",
    noteHelpFilled: "The trip owner sees this note when they update the proposal.",
    noteHelpEmpty: "Write a few words about what should change, then send.",
    sending: "Sending…",
    sendRequest: "Send request",
    youApproved: "You approved",
    approving: "Approving…",
    approve: "Approve",
    updateRequest: "Update request",
    requestChanges: "Ask for changes",
    changeAnyTime: "You can change your answer any time.",
    readFull: "Read the full proposal",
    whatItTouches: "What it touches",
    anItem: "An item in the plan",
    fromIdeas: "From the ideas",
    anIdea: "An idea from the list",
    discuss: "Discuss",
    home: "Home",
    // group decisions: everyone picks one option
    decision: (date: string) => `Group decision · ${date}`,
    decidedAs: (title: string) => `Decided: ${title}`,
    votedOf: (n: number, total: number) => `${n} of ${total} chosen`,
    noAgreement: "No agreement yet",
    ownerPicks: "A trip owner chooses one option.",
    ownerPickOne: "Choose one. Your choice decides it.",
    ownerPicksTheirs: "A trip owner chooses. You can read the options here.",
    pickOne: (n: number) => `Choose one. It's decided when ${groupOfYou(n)} choose the same option, or at the deadline by most picks.`,
    yourPick: "Your pick",
    choose: "Choose",
    saving: "Saving…",
    pickedWaiting: (names: string) => `Saved. Waiting on ${names}.`,
    pickedAll: (title: string) => `That's everyone: ${title}. It goes into the draft shortly.`,
    pickedAllLater: (title: string) => `That's everyone: ${title}. Next, it goes into the draft.`,
    pickedSplit: "Saved. Not everyone has chosen the same option yet.",
    splitBody: "Everyone has chosen, but not the same option. Talk it over in Discuss; anyone can change their pick.",
    picked: "chose",
    noPicks: "Nobody has chosen this yet",
    // the rule, in plain words (src/shared/proposals.ts). `by` / `at` come from components/collab/closeWhen.ts:
    // "by 6 pm today", "by the end of Fri 20 Nov (trip time)", "by Fri 20 Nov". One verb family: goes into the draft / closes.
    ifNobody: (by: string) => `If nobody asks for changes ${by}, this goes into the draft.`,
    /** A proposal published before the 48-hour rule (no deadline): it still needs every traveler. */
    needsAll: (n: number) => `This goes into the draft once ${groupOfYou(n)} approve.`,
    onHold: (names: string) => `On hold: ${names} asked for changes. It goes into the draft once that's settled.`,
    onHoldDay: (names: string, by: string) => `On hold: ${names} asked for changes. If it isn't settled ${by}, it closes and nothing changes.`,
    closesMost: (at: string) => `Closes ${at} — the option with the most picks wins.`,
    /** A group decision with no deadline. */
    closesAll: (n: number) => `Closes once ${groupOfYou(n)} choose the same option.`,
    tie: (titles: string) => `Tied: ${titles}. It stays open until someone changes their pick.`,
    passedNobody: "Passed — nobody asked for changes",
    passedAll: (n: number) => `Passed — ${groupOfThem(n)} approved`,
    /** Expired: someone asked for changes and the day it was about ended first. */
    closedAsked: (names: string) => `Closed — ${names} asked for changes and the day ended first, so nothing changed`,
    closedDay: "Closed — changes were asked for and the day ended first, so nothing changed",
    closedBadge: "Closed",
    whoAnswered: (name: string, what: string) => `${name}: ${what}`,
    decidedMost: (title: string) => `Decided: ${title} — most picks`,
    closed: "This has closed, so answers can't change.",
    withdraw: "Take back my answer",
    withdrawn: "Answer taken back.",
    answered: (n: number, total: number) => `${n} of ${total} answered`,
    /** Countdown inside the last day: "5 h 20 min", "40 min". */
    left: (h: number, m: number) => (h > 0 ? `${h} h ${m} min` : `${Math.max(1, m)} min`),
    // ---- fix-code (R1): proposals made under the old rule (src/shared/proposals.ts, POST_TRIP_RULE_FROM) ----
    notApproved: "Expired — it wasn't approved in time",
    // ---- PROPOSAL_PASS_RULE "majority": 48 hours after it goes up, it passes if more approved than asked for changes ----
    /** The rule in one line on an open proposal. `by` is from closeWhen ("by 6 pm today", "by Fri 20 Nov"). */
    ifMajority: (by: string) => `If more of you approve than ask for changes ${by}, this goes into the draft. If nobody has answered, it waits.`,
    /** The close has passed with nobody answering: it stays open instead of passing or expiring. */
    waitsForAnswers: "Waiting for answers. It goes into the draft as soon as more of you approve than ask for changes.",
    waitsForAnswersBadge: "Waiting for answers",
    /** Passed because more approved than asked for changes. */
    passedMajority: (approved: number, total: number) => `Passed — ${approved} of ${total} approved`,
    /** Approvals did not outnumber the requests for changes. */
    notEnoughApprovals: (names: string) => `On hold: ${names} asked for changes, and as many asked as approved. It goes into the draft once more of you approve.`,
    /** A dated proposal whose day ended before it passed. */
    closedNoMajority: "Closed — it wasn't approved before the day ended, so nothing changed",
    needsAllAt: (n: number, by: string) => `This goes into the draft only if ${groupOfYou(n)} approve ${by}.`,
  },

  /** Ballots (lib/ballots.ts): a short list of options for one decision. */
  ballots: {
    title: (kind: string, city?: string): string => {
      const what: Record<string, string> = { hotel: "Hotel", restaurant: "Food", experience: "Things to do", shop: "Shopping", destination: "Which cities" };
      return city ? `${what[kind] ?? kind} in ${city}` : (what[kind] ?? kind);
    },
    closes: (when: string) => `closes ${when}`,
    closedOn: (when: string) => `closed ${when}`,
    leading: (name: string, n: number) => (n > 0 ? `Leading: ${name} — ${n === 1 ? "1 top pick" : `${n} top picks`}` : `Leading: ${name}`),
    tie: (names: string) => `Tied: ${names}`,
    none: "No reactions yet",
    decided: (name: string, reason?: string) => (reason ? `Decided: ${name} because ${reason}` : `Decided: ${name}`),
    closedWith: (name: string) => `Closed: ${name} was the favourite`,
    closedNone: "Closed with no clear favourite",
    ask: "React to each option: it decides this one.",
    options: (n: number) => `${n} options`,
    /** The ballot view (?ballot=<id> on a collection page): its question on top. */
    question: (kind: string, city?: string): string => {
      const what: Record<string, string> = { hotel: "Which hotel", restaurant: "Where should we eat", experience: "What should we do", shop: "Where should we shop", destination: "Which cities" };
      const q = what[kind] ?? "Which one";
      return city ? `${q} in ${city}?` : `${q}?`;
    },
    /** `at` from closeWhen: "at the end of Fri 13 Nov (trip time)". */
    closesAt: (at: string) => `Closes ${at}`,
    closedOnDay: (day: string) => `Closed on ${day}`,
    showAll: "Show all",
  },

  /** Home's strip of proposals waiting for me (components/collab/PendingApprovals.tsx). */
  pending: {
    title: (n: number) => (n === 1 ? "1 proposal needs your answer" : `${n} proposals need your answer`),
    /** The first one to close: "Next one goes into the draft by Fri 20 Nov" (its card says "unless someone asks for changes"). */
    goesIn: (by: string) => `Next one goes into the draft ${by}`,
    /** Under "majority" it only goes in if more approve than ask for changes. */
    goesInMajority: (by: string) => `Next one can go into the draft ${by}`,
    closes: (at: string) => `Next one closes ${at}`,
    onHold: "On hold: changes asked for",
    /** The first one is the owner's to decide (roadmap 5.8): it has no deadline of its own. */
    ownerDecides: "Yours to decide: a big change",
    open: "Open the proposal",
  },

  backlogPage: {
    lede: "Found a TikTok, a restaurant or a better hotel? Drop it here.",
    lanes: { open: "Open", voting: "Waiting for answers", done: "Closed" },
    empty: {
      open: "Nothing waiting. Drop an idea above.",
      voting: "Nothing is waiting for answers right now.",
      done: "Nothing finished yet. Ideas land here once they're in the plan (or not this time).",
    },
    triageRunning: "Adding the latest ideas to the plan now. ",
    triageAuto: "New ideas are added to the plan automatically, usually within about half an hour. ",
    bigWait: "Big changes wait for the trip owner.",
    stage: "Stage",
    loadError: "Couldn't load the ideas. Check your connection and try again.",
    nothingHere: "Nothing here",
    // the pinned questions
    questionsTitle: "Questions for the group",
    anyoneCanAnswer: "Anyone can answer",
    askedOf: (name: string) => `Asked of ${name} first`,
    askedOfYou: "Only you were asked",
    answered: "Answered",
    waitingAnswer: "Waiting for an answer",
    // search and filters
    search: "Search ideas",
    ideaDeleted: "Idea deleted",
    clearSearch: "Clear search",
    type: "Type",
    allTypes: "All types",
    addedBy: "Added by",
    everyone: "Everyone",
    you: (name: string) => `${name} (you)`,
    noMatch: "Nothing matches",
    noMatchBody: "Try other words, another stage, or clear the filters.",
    clearFilters: "Clear filters",
    // the list
    thisWeek: "This week",
    showMore: (n: number) => `Show ${n} more`,
    // the detail sheet
    comments: "Comments",
    yourAnswer: "Answer the question",
    questionTitle: "Question for the group",
    linkedCount: (n: number) => (n === 1 ? "1 thing added to the plan" : `${n} things added to the plan`),
  },

  /** The owner's review queue (roadmap 5.8): big changes only a trip owner decides. */
  ownerReview: {
    section: "For the owner to decide",
    sectionMine: "For you to decide",
    waitingBadge: "Waiting for the owner",
    approvedBadge: "Approved",
    declinedBadge: "Changes requested",
    yours: "This is a big change, so only a trip owner decides it. The group doesn't answer it.",
    theirs: "This is a big change, so a trip owner decides it. You can read it and discuss it here.",
    closesBy: (by: string) => `If nobody decides it ${by}, it closes and nothing changes.`,
    approvedBy: (name: string) => `${name} approved it. It reaches the draft next.`,
    declinedBy: (name: string) => `${name} asked for changes. The plan stays as it is.`,
    approvedByOwner: "A trip owner approved it. It reaches the draft next.",
    declinedByOwner: "A trip owner asked for changes. The plan stays as it is.",
    dayPassed: "Its day passed before anyone decided, so nothing changes.",
    whatChanges: "What changes",
    now: "Now",
    becomes: "Becomes",
    nothingYet: "not set",
    alsoTouches: "Also touches",
    look: "A new look for the app",
    lookHelp: "Approving makes it the trip's look for everyone. To see it in light and dark or adjust it first, open it in the picker.",
    lookAgain: "You can open it in the picker again to adjust it and save it.",
    approveLook: "Use this look and approve",
    lookFailed: "Couldn't set the look. Nothing was changed.",
    lookTheirs: "A trip owner can try it in the picker.",
    lookGallery: (id: string) => `The gallery look "${id}"`,
    /** A suggested look's own artwork (roadmap 5.17), shown beside its colours. */
    lookOwnEmblem: "Emblem made for this trip",
    lookOwnBackdrop: "Backdrop made for this trip",
    openInPicker: "Open in the picker",
    /** A suggested trip icon (roadmap 5.13): an image the routine made, for the home screen and the browser tab. */
    icon: "A new icon for the app",
    iconAlt: "The suggested icon: a picture for the trip's app on phones' home screens and in the browser tab",
    iconHelp: "It replaces the seal on phones' home screens and in the browser tab. Approving makes it the app's icon.",
    iconTheirs: "If a trip owner approves it, it becomes the app's icon on everyone's home screen.",
    iconGone: "This icon is no longer stored, so it can't be used. Ask for changes to get another one.",
    approveIcon: "Use this icon and approve",
    iconFailed: "Couldn't set the icon. Nothing was changed.",
    approve: "Approve",
    approving: "Approving…",
    decline: "Ask for changes",
    declining: "Sending…",
    declineWhy: "What should change? (optional)",
    declinePlaceholder: "A few words for whoever wrote it",
    confirmDecline: "Send request",
    approvedToast: "Approved. It is not in the plan yet: it reaches the draft next.",
    declinedToast: "Asked for changes. The plan stays as it is.",
  },

  approvalsPage: {
    lede: "Proposals to change the plan, for the group to answer.",
    /** "How it works": four steps; the third lists the rule that applies to this trip. */
    steps: (assistant: string) => [
      { title: "Drop an idea", body: "A TikTok, a restaurant, a hotel or a change, on the Ideas page." },
      { title: `${assistant} writes it up`, body: "Each idea becomes a proposal in plain words. Big changes wait for the trip owner." },
      { title: "The group answers", body: "Approve, or ask for changes with a note." },
      { title: "It goes into the draft", body: `${assistant} adds it to the draft, and everyone sees it when the draft is published. It is logged in Decisions and the ideas are marked done.` },
    ],
    /** One sentence per rule, under step 3, for the group rule the trip has. */
    rules: {
      "no-objection": ["It passes when everyone approves, or 48 hours after it goes up if nobody asks for changes.", `A proposal about one day closes at the end of that day (${tripSettings().country} time).`],
      majority: [
        "It passes when everyone approves, or 48 hours after it goes up if more of you approved than asked for changes.",
        "If nobody has answered by then, it waits.",
        `A proposal about one day closes at the end of that day (${tripSettings().country} time).`,
      ],
      everyone: ["It passes once every one of you approves.", "If that has not happened 48 hours after it goes up, it closes and the plan stays as it is.", `A proposal about one day closes at the end of that day (${tripSettings().country} time).`],
    } as Record<"majority" | "no-objection" | "everyone", string[]>,
    /** Shown only while an older proposal is on the page. */
    olderRule: "Older proposals, from before this rule, still need everyone.",
    needYourVote: (n: number) => (n === 1 ? `${n} proposal needs your answer.` : `${n} proposals need your answer.`),
    caughtUp: "You're all caught up. Waiting on the others.",
    noProposals: "No proposals yet",
    noProposalsBody: (assistant: string) => `${assistant} turns ideas into proposals, and they show up here for all of us to answer. Big ones go to the trip owner first.`,
    noProposalsBodyOwner: (assistant: string) => `${assistant} turns ideas into proposals. It makes small changes itself and sends big ones here for you to decide.`,
    needsYourVote: "Needs your answer",
    waitingOthers: "Waiting for answers",
    openProposals: "Open proposals",
    nothingToVote: "Nothing to answer",
    allDecided: "Every proposal has been decided. New ones show up here.",
    decided: "Closed",
    howItWorks: "How it works",
  },

  suggest: {
    /** The button's name, its tooltip and the dialog's title; the words it shows from 640px wide. */
    button: "Suggest a change",
    /** The words the button shows on a phone, beside its icon. */
    buttonShort: "Suggest",
    /** Quick picks by scope; "Something else" is added after them. */
    picks: {
      item: ["Skip it", "Swap it for something else", "Change the day or time"],
      day: ["Make it lighter", "Swap something out", "Move something to another day"],
      city: ["Skip this city", "Fewer nights", "More nights"],
      trip: ["Add or drop a city", "Change the order", "More free time"],
      add: ["A sight or activity", "A meal or snack", "Shopping", "Free time"],
    },
    somethingElse: "Something else",
    sayWhat: "Say what you'd change.",
    pickOrSay: "Pick one, or say what you'd change.",
    titleOther: (item: string, text: string) => `Change ${item}: ${text}`,
    titlePick: (pick: string, item: string) => `${pick}: ${item}`,
    sent: "Suggestion sent. It becomes a proposal for all of you.",
    sending: "Sending…",
    send: "Send suggestion",
    /** Follows the item's name in bold. */
    /** Follows the item's name in bold, under PROPOSAL_PASS_RULE "majority". */
    introMajority:
      ". Not keen? Say what you'd change. It becomes a proposal for all of you, and it goes into the draft after 48 hours if more of you approve than ask for changes. Big changes, like dropping a city, go to the trip owner first.",
    /** Follows the item's name in bold, under the group rule "everyone". */
    introEveryone:
      ". Not keen? Say what you'd change. It becomes a proposal for all of you, and it goes into the draft once every one of you approves. Big changes, like dropping a city, go to the trip owner first.",
    intro:
      ". Not keen? Say what you'd change. It becomes a proposal for all of you, and it goes into the draft after 48 hours unless someone asks for changes. Big changes, like dropping a city, go to the trip owner first.",
    whatWouldChange: "What would you change?",
    why: "Why, or what instead?",
    optional: "(optional, but it helps the others decide)",
    placeholderPlace: "e.g. Two nights is enough; I'd rather have an extra day in Wintervale",
    placeholderItem: "e.g. Too much walking after the Lake Test day",
    // "Add something" on a day
    addButton: "Add something",
    addIntro: ": what would you add? It becomes a proposal for all of you.",
    whatToAdd: "What kind of thing?",
    addWhat: "What, and when?",
    placeholderAdd: "e.g. The Church of the Good Shepherd at sunset (it's under Experiences and Events), or paste a link",
    sayWhatToAdd: "Say what you'd add.",
    titleAdd: (day: string, what: string) => `Add to ${day}: ${what}`,
    suggestedChanges: "Suggested changes",
    suggested: (name: string) => `${name} suggested: `,
  },

  forward: {
    short: "Booked it yourself? Forward the confirmation email to",
    /** The same, short enough for two lines on a phone */
    shortPhone: "Booked it yourself? Forward the email to",
    log: "Forwarded emails",
    copied: "Address copied.",
    copyFailed: "Couldn't copy. Press and hold the address instead.",
    title: "Forward a confirmation",
    copy: "Copy",
    copyAddress: "Copy the address",
    /** Top strip: "1 email being added" (tap to see the Emails tab) */
    beingAdded: (n: number) => `${n} ${n === 1 ? "email" : "emails"} being added`,
    noneTitle: "No forwarded emails yet",
    noneBody: (address: string) => `Booked something yourself? Forward the confirmation email to ${address} and it's added to Bookings.`,
    hasAttachments: "has attachments",
    logged: "Logged",
    forwardedBy: (user: string, ago: string) => `Forwarded by ${user} ${ago} · being added to Bookings`,
    filesFromEmail: "Files from this email",
    seeBooking: "See the booking",
    /** The trip owner's "New address" (the old address stops working at once) */
    replace: "New address",
    keep: "Keep it",
    replaceWarning: "Make a new address? The old one stops working at once, so update anywhere you saved it.",
    replaced: "New address ready.",
    replaceFailed: "Couldn't make a new address. Try again.",
  },

  picker: {
    clear: "Clear selection",
    placeholder: "Search hotels, food, tours, walks…",
    nothing: "Nothing matches.",
    more: (shown: number, total: number) => `Showing ${shown} of ${total}. Type to narrow it down.`,
    // the picker for adding a stop to a day (Edit day)
    stopPlaceholder: "Search places to add…",
    typeLabel: "Type of place",
    types: { all: "All", food: "Food", sights: "Sights and experiences", shops: "Shops" },
    plannedFor: (day: string) => `Planned for ${day}`,
    alreadyToday: "Already on this day",
  },

  waitingForVote: (n: number) => `${n} waiting for your answer`,

  tickets: {
    tooBig: (name: string) => `${name} is over 15 MB.`,
    added: 'Added. To open it with no signal, tick "Also keep our tickets" under Save for offline (Prepare page).',
    keep: "Keep",
    removeFile: (name: string) => `Remove ${name}`,
    list: "Tickets",
    addAnother: "Add another ticket",
    add: "Add tickets",
  },

  tiktok: {
    openOnTikTok: " · open on TikTok",
    newTab: (host: string) => `(${host}, opens in a new tab)`,
    play: (title?: string) => `Play TikTok video${title ? `: ${title}` : ""} (loads from tiktok.com)`,
    tapToPlay: " · tap to play",
    usesData: "uses data",
    frameTitle: (title?: string) => (title ? `TikTok: ${title}` : "TikTok video"),
    open: "Open on TikTok",
    close: "Close video",
  },

  comments: {
    none: "No comments yet.",
    keep: "Keep",
    delete: "Delete comment",
    deleted: "Comment deleted",
    placeholder: "Add a comment…",
    label: "Comment",
    send: "Send comment",
    audience: "Only the travelers see these.",
  },

  /** Reactions to options (★ / 👍 / 👎 stored as 2 / 1 / -1). */
  votes: {
    group: "Reactions",
    firstChoice: "Top pick",
    like: "Yes",
    notForMe: "No",
    /** A reaction button's accessible name: "Top pick: Da Dong". */
    on: (label: string, item: string) => `${label}: ${item}`,
    /** The group's name on one card: "Reactions to Da Dong". */
    groupOn: (item: string) => `Reactions to ${item}`,
    /** A card's tally, read out: "Top pick: Alex (you), Blair; Yes: Casey". */
    you: (name: string) => `${name} (you)`,
  },
};
