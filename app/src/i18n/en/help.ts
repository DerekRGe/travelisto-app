/**
 * The public help page for people invited to follow a trip (help.example.test, built by scripts/build-brand-pages.ts
 * from scripts/brand-pages.ts). Nobody is signed in there, so the page holds English and Spanish and shows the browser's language (a switch at the top; both without JavaScript).
 *
 * Keep it trip-neutral: no trip, country or traveler names. Relatives of any trip may read it.
 * The tab names come from the app's own labels (shell.nav, family.nav), so renaming a tab updates the page.
 * When a family tab is added, removed or changes what it shows, update `tabs` here and in es-MX/help.ts:
 * scripts/brand-pages.test.ts fails until the help page covers every family tab and brand/public is rebuilt.
 */
export const help = {
  title: "Trip app help",
  heading: "Using the trip app",
  lede: "Someone invited you to follow their trip. Here's how to get in, keep it on your phone and find your way around.",
  /** This language's own name, on the language switch at the top. */
  languageName: "English",
  /** The language switch's label for screen readers (shown with the Spanish one: "Language · Idioma"). */
  chooseLanguage: "Language",
  contents: "On this page",
  signIn: {
    title: "Sign in",
    steps: [
      "Open the link in the invite you were sent.",
      "Type the email address that the person who invited you added.",
      "Tap Send me a code. The code arrives by email within a minute or two.",
      "Type the code. You stay signed in on that phone or computer for a few months.",
    ],
    noCode: "No code after 2 minutes? Check spam. If it still doesn't come, that email isn't on the list yet, or it's still waiting for a second traveler to approve it: ask whoever invited you.",
    again: "Signed out later? Open the link again and ask for a new code.",
  },
  /**
   * {share}, {more}, {add} and {menu} in a step show the button's icon (iPhone Share, ⋯, Add to Home Screen,
   * Android ⋮) next to its name. Use the same ones in both languages; the words still name the button.
   */
  homeScreen: {
    title: "Add it to your Home Screen",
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
      steps: [
        "Open the link in Chrome.",
        "Tap the menu {menu} at the top right.",
        "Tap Add to Home screen or Install app, then Install.",
        "From now on, open the app from the new icon.",
      ],
    },
  },
  around: {
    title: "Finding your way around",
    lede: "On a phone the tabs are along the bottom. On a computer they're in the sidebar.",
    /** One line per family tab (app/nav.ts FAMILY_TABS_AFTER), keyed like the tabs. */
    tabs: {
      home: "Where the travelers are and what they're doing today, in their time and yours.",
      itinerary: "The plan day by day, with a photo for each stop.",
      journal: "What the travelers post along the way: places, food and photos.",
      keepsake: "Once the trip is over: the whole trip as it happened, to look back on, share or print.",
      map: "Every place in the plan on one map, or pick a day to see its stops in order.",
    },
    afterTrip: "after the trip",
    settings: "Tap Settings at the top right (on a computer, at the bottom of the sidebar) to change the language between English and Spanish, turn on notifications for new journal posts, or sign out.",
  },
  privacy: {
    title: "What you can see",
    body: "You can read the plan, the photos and the journal. You can't change anything, and bookings and costs stay private to the travelers.",
  },
  questions: "Anything else? Ask whoever invited you.",
};
