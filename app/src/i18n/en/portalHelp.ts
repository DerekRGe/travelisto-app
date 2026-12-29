/**
 * The help page (/help on the portal's address, roadmap U.6): one page for the portal and every trip, readable signed out.
 * It starts from the old public help page's text (help.ts, kept for the static brand page) and adds the portal, the roles and feedback.
 *
 * Trip-neutral: no trip, place or person. Tab and group names are NOT written here: src/portal/help-guide.ts takes them from
 * navWords.ts, the app's own labels. What is written here is what each tab and group is for, keyed like the tabs (TabKey) and the
 * sidebar groups (app/nav.ts): src/portal/help-guide.test.ts fails when a phone tab or a sidebar group has no entry in both languages.
 * {share}, {more}, {add} and {menu} in a Home Screen step draw the button's icon, as on the static page.
 */
export const portalHelp = {
  title: "Help",
  heading: "How Travelisto works",
  lede: "How to sign in, keep the app on your phone, find your way round a trip and tell us what to fix or add.",
  contents: "On this page",
  /** Section titles, in the order the page shows them (also the contents list). */
  sections: { signIn: "Signing in", install: "Keep it on your phone", portal: "Your trips", around: "Finding your way round a trip", feedback: "Sending feedback" },
  signIn: {
    steps: [
      "Open the link in your invitation, or go to the Travelisto address you were given.",
      "Type the email address that the person who invited you used.",
      "Tap Send code. The code arrives by email within a minute or two.",
      "Type the code. You stay signed in on that phone or computer for a few months.",
    ],
    noCode: "No code after 2 minutes? Check spam. If it still doesn't come, that email isn't on the list yet: ask whoever invited you.",
    again: "Signed out later? Open the link again and ask for a new code.",
  },
  homeScreen: {
    why: "It then opens like an app, full screen, from its own icon. On iPhone it's also the only way to get notifications.",
    iphone: {
      title: "iPhone and iPad",
      steps: [
        "Open the link in Safari.",
        "Tap Share {share} (the square with an arrow pointing up). If you don't see it, tap {more} first.",
        "Scroll down, tap Add to Home Screen {add}, then Add.",
        "From now on, open the app from the new icon.",
      ],
      note: "The first time you open it from the icon, sign in once more. That's normal: the icon keeps its own sign-in.",
    },
    android: {
      title: "Android",
      steps: ["Open the link in Chrome.", "Tap the menu {menu} at the top right.", "Tap Add to Home screen or Install app, then Install.", "From now on, open the app from the new icon."],
    },
  },
  portal: {
    intro: "Travelisto is the front door: one account for every trip you are on.",
    items: [
      "My trips lists the trips you go on, as an owner or a traveler. Following lists the trips you read along with from home.",
      "An invitation to a trip appears at the top of your trips. Tap Accept to join it.",
      "The language buttons at the top switch between English and Spanish. Your choice follows you into your trips.",
      "Your account menu, at the top right, has Send feedback and Sign out.",
    ],
  },
  around: {
    lede: "On a phone the tabs are along the bottom. On a computer the same places are in the sidebar.",
    roles: {
      title: "What each person sees",
      traveler: { title: "Travelers", body: "You can read and change the plan, add bookings and spending, and post to the journal. Everything below is yours." },
      follower: { title: "Followers", body: "You read the plan, the photos and the journal from home. You can't change anything, and bookings and costs stay private to the travelers." },
      owner: { title: "Owners", body: "You are a traveler who also looks after the trip itself. Settings has a part called This trip: its people, look, profile and history, its languages and its group rules." },
    },
    tabsTitle: "The tabs on your phone",
    /** One line per phone tab, keyed like the tabs (app/nav.ts TabKey). A tab that only some people or some phases have says so. */
    tabs: {
      home: "Where the trip stands: the countdown and what needs doing before, then what is happening today.",
      itinerary: "The plan day by day, with a photo for each stop.",
      explore: "Places to stay, eat and visit, and the map, to look through and choose from (travelers, before the trip).",
      prepare: "Checklists and how-to guides for getting ready (travelers, before the trip).",
      journal: "What the travelers post along the way: places, food and photos. Followers have it as a tab; travelers see it on the trip and after it.",
      keepsake: "Once the trip is over: the whole trip as it happened, to look back on, share or print.",
      map: "Every place in the plan on one map, or pick a day to see its stops in order.",
      spend: "Who paid what, and who owes whom (travelers, on the trip and after it).",
      more: "The way to everything else, always the last tab: bookings, documents, the Trip and Explore pages, and Settings, Help and Feedback (travelers).",
    },
    groupsTitle: "The sidebar on a computer",
    /** One line per sidebar group, keyed like the groups in app/nav.ts. `top` has no heading in the sidebar: it holds the tabs. */
    groups: {
      top: "At the top, always: Home and Days, then Documents until the trip is over.",
      now: "Then the two places most used right now: Prepare and Bookings before the trip, Map and Spend on it, Journal and Spend after it.",
      hubs: "Then Trip and Explore. Each opens a page that lists everything in it: Trip has bookings, money, the journal, and Together (ideas, approvals and editing the plan); Explore has the map, places to stay, food and things to do. After the trip, Past planning keeps the planning pages to read.",
    },
    settings: "Settings is at the bottom of the sidebar on a computer. On a phone, travelers tap their initial at the top right or open More; followers tap Settings at the top right. It holds your language, how prices show, notifications, help, and signing out.",
    /** Where a trip's documents are (roadmap F.7). */
    documents:
      "Documents holds the PDFs the group prepared, such as a packing list. It is on Home, in More on a phone and in the sidebar on a computer. Once you open one, it stays on your device for when there's no signal; Save for offline, in Prepare, keeps them all. Followers don't see documents.",
  },
  feedback: {
    body: "Something wrong, or something you wish the app did? Tell us with Send feedback. You'll find it in your account menu in Travelisto and below. Inside a trip it is called Feedback: at the bottom of the sidebar, in More on a phone, and in Settings. It shows you exactly what will be sent before you send it.",
    shortcut: "On a computer you can also press {keys} anywhere.",
    notForTrip: "Feedback is about the app. To suggest something for a trip, use that trip's Ideas.",
    signedOut: "Sign in to send feedback.",
    signIn: "Sign in",
  },
  questions: "Anything else? Ask whoever invited you.",
};
