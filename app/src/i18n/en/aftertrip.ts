/** After the trip and the week before it: the travelers' Home, the Keepsake, and the family's "they're home". */
export const aftertrip = {
  /** Travelers' Home after the trip (components/home/HomeAfter). */
  home: {
    heading: "Home again",
    /** Under the heading on the route map: "14 days · 4 cities · 2,840 km". */
    summary: (days: number, cities: number, km: number | null) =>
      [days === 1 ? "1 day" : `${days} days`, cities === 1 ? "1 city" : `${cities} cities`, km ? `${km.toLocaleString("en")} km` : ""].filter(Boolean).join(" · "),
    photos: {
      title: "Photos from the trip",
      openKeepsake: "Open the Keepsake",
      seeAll: (n: number) => `See all ${n} photos`,
    },
    chapters: {
      title: "City by city",
      days: (n: number) => (n === 1 ? "1 day" : `${n} days`),
      stops: (n: number) => (n === 1 ? "1 stop" : `${n} stops`),
      photos: (n: number) => (n === 1 ? "1 photo" : `${n} photos`),
    },
    balance: {
      title: "Your balance",
      youOwe: (who: string, amount: string) => `You owe ${who} ${amount}`,
      owesYou: (who: string, amount: string) => `${who} owes you ${amount}`,
      /** Settled: the balance is this one line under the Keepsake (S-F21) */
      settledLine: "Money's all settled: nobody owes you and you owe nobody.",
      openSpend: "See all the spending",
    },
    numbers: {
      title: "The trip in numbers",
      went: "Stops we went to",
      skipped: "Stops we skipped",
      photos: "Photos",
      posts: "Journal posts",
      spent: "Spent each",
      spentNote: "Shared costs, split evenly, in your currency.",
    },
    story: {
      title: "Finish the story",
      lede: "These days have nothing in the journal yet. A photo or two is enough.",
      nothingYet: (day: string) => `Nothing yet for ${day}`,
      add: "Add photos",
      showMore: (n: number) => `Show ${n} more`,
      showLess: "Show fewer",
      complete: "Every day has something in the journal.",
    },
    activity: {
      title: "From family",
      reactions: (n: number) => (n === 1 ? "1 new reaction" : `${n} new reactions`),
      replies: (n: number) => (n === 1 ? "1 new reply" : `${n} new replies`),
      posts: (n: number) => (n === 1 ? "1 new post" : `${n} new posts`),
      read: "Open the journal",
    },
    keepsakeBody: "The trip day by day as it happened, with your photos. To share or print.",
    archive: "Still here if you need it",
  },

  /** Travelers' Home in the last week before the trip (components/home/HomeFinalWeek). */
  finalWeek: {
    /** Nothing here names a kind of transport (roadmap D.8, S-F6): a trip may start by train, car or ferry. */
    countdown: (n: number) => (n <= 0 ? "We leave today" : n === 1 ? "Tomorrow we leave" : `${n} days to go`),
    title: "Before we go",
    offlineTitle: "Save the plan for offline",
    offlineBody: "So tickets, addresses and maps work without a signal.",
    firstDay: "First day",
    firstNight: "First night",
    /** One of the first day's legs, in its own mode word: "Train: Faraway → Harbourtown, 08:40 → 10:05" */
    leg: (mode: string, route: string, time: string) => `${mode}: ${route}${time ? `, ${time}` : ""}`,
    showDriver: "Show this to the driver",
    weather: "Weather on the first day",
    planLinks: "The rest of the plan",
  },

  /** The Keepsake page (pages/KeepsakePage). Its name is `shell.nav.keepsake`. */
  keepsake: {
    lede: "The trip as it happened.",
    printAction: "Print or save as PDF",
    views: { label: "How to look", story: "Day by day", photos: "Photos" },
    photoOrder: { label: "Photo order", byDay: "By day", newest: "Newest first" },
    route: "Route",
    travelers: "Travelers",
    /** The cover's one line of numbers: only the ones that are not zero ("6 days, 3 cities and 12 photos"). */
    numbers: {
      days: (n: number) => (n === 1 ? "1 day" : `${n} days`),
      cities: (n: number) => (n === 1 ? "1 city" : `${n} cities`),
      stops: (n: number) => (n === 1 ? "1 place we went to" : `${n} places we went to`),
      photos: (n: number) => (n === 1 ? "1 photo" : `${n} photos`),
      posts: (n: number) => (n === 1 ? "1 post" : `${n} posts`),
    },
    went: "We went",
    wentVia: { went: "Marked as done", checkin: "Checked in", post: "In the journal" },
    checkedInAt: (time: string) => `Checked in ${time}`,
    plannedOnly: (list: string) => `Planned: ${list}`,
    photoCount: (n: number) => (n === 1 ? "1 photo" : `${n} photos`),
    noPhotosAtAll: "No photos yet.",
    openPhoto: (alt: string) => `Open photo: ${alt}`,
    by: (name: string) => `by ${name}`,
  },

  /** Family, after the trip. */
  family: {
    home: "They're home",
    homeBody: "The trip is over and everyone is home. Here is how it went.",
    open: "Open the Keepsake",
    latest: "Latest posts",
    react: "Tap a heart or leave a reply on a post. They read every one.",
    over: "The trip is over. Stops that were done are shown with what the travelers posted. Others are only the plan.",
  },
};
