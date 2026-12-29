/** Explore: destinations, city pages, hotels, food, experiences, shopping, the shared list/card/sheet, doc pages. */
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export const explore = {
  /** Item kinds (lib/items KIND_META). */
  kinds: {
    destination: "City",
    hotel: "Hotel",
    restaurant: "Food",
    shop: "Shopping",
    experience: "Experience",
    transport: "Transport",
    place: "Place",
  } as Record<string, string>,
  /** Status buckets and lanes (the status words themselves are in common.status). */
  decided: "Chosen",
  lanes: { chosen: "Chosen", options: "Options" },
  filterByStatus: "Filter by status",
  filterByCity: "Filter by city",
  all: "All",
  /** The "All" chip in the city filter. */
  allCitiesShort: "All",
  /** Experience sub-kinds: plural for filters, one for a single item. */
  expKinds: {
    sight: { label: "Sights", one: "Sight" },
    tour: { label: "Tours", one: "Tour" },
    driver: { label: "Drivers", one: "Driver" },
    ticket: { label: "Tickets", one: "Ticket" },
    show: { label: "Shows", one: "Show" },
    activity: { label: "Activities", one: "Activity" },
  } as Record<string, { label: string; one: string }>,
  shopKinds: { store: "Store", market: "Market", street: "Shopping street", mall: "Mall" },
  /** Place kinds (stations, airports…) on a city page. */
  placeKinds: {
    station: "station",
    airport: "airport",
    area: "area",
    sight: "sight",
    hotel: "hotel",
    pickup: "pickup",
    other: "other",
  } as Record<string, string>,
  /** Restaurant tiers (the Michelin star levels show as ★). */
  tiers: {
    stars: "Michelin stars",
    bib: "Bib Gourmand",
    michelinSelected: "Michelin Selected",
    blackPearl: "Black Pearl",
    mustEat: "Must eat",
    streetFood: "Street food",
    local: "Local",
    starsTitle: (n: number) => `Michelin ${n} star${n === 1 ? "" : "s"}`,
  },

  // ---------------------------------------------------------------- chips and booking notes
  heights: "Heights",
  bookBy: (date: string) => `Book by ${date}`,
  free: "Free",
  needsBooking: "Needs booking",
  opens: (date: string) => `Opens ${date}`,
  bookableNow: "Bookable now",
  via: (provider: string) => `via ${provider}`,
  countdown: {
    today: "today",
    inDays: (n: number) => `in ${plural(n, "day")}`,
    daysAgo: (n: number) => `${plural(n, "day")} ago`,
  },

  // ---------------------------------------------------------------- filter bar and sheet
  filter: "Filter",
  filterActive: (n: number) => `Filter, ${n} active`,
  map: "Map",
  backToList: "Back to the list",
  showOnAMap: "Show on a map",
  clearAll: "Clear all",
  shown: (n: number) => `${n} shown`,
  activeFilters: "Active filters",
  removeFilter: (label: string) => `Remove filter: ${label}`,
  view: "View",
  list: "List",

  // ---------------------------------------------------------------- shared list (TrackedCollection)
  collection: {
    emptyTitle: (kind: string) => `No ${kind.toLowerCase()} ideas yet`,
    emptyBody: "They'll show up here as we research.",
    chosenMark: "chosen",
    toVote: (n: number) => `${n} to decide`,
    toVoteOn: (n: number) => `${n} to decide`,
    city: "City",
    voting: "Group decision",
    nextCloses: (when: string) => `next closes ${when}`,
    openVotes: "Open decisions",
    allCities: "All cities",
    /** "2 of 5" + "cities chosen" */
    citiesChosenCount: (n: number, total: number) => `${n} of ${total}`,
    citiesChosen: "cities chosen",
    mapOf: (kind: string) => `Map of ${kind.toLowerCase()}`,
    nothingToMap: "Nothing to map here",
    noLocations: "None of these have a location yet.",
    nothingHere: "Nothing here",
    nothingMatches: "Nothing matches these filters. Clear a filter to see more.",
    /** Everything there is was decided against. */
    allRejected: "Everything here was decided against: it is under Show rejected.",
    showRejected: "Show rejected",
    otherCity: "Other",
    otherOptions: "Other options",
  },

  // ---------------------------------------------------------------- card and detail sheet
  card: {
    changeSuggested: "Change suggested",
    /** An option planning help found that this person has not looked at yet. */
    isNew: "New",
    comments: (n: number) => plural(n, "comment"),
  },
  sheet: {
    browse: "Browse the list",
    previous: "Previous",
    previousKey: "Previous (←)",
    next: "Next",
    nextKey: "Next (→)",
    comments: "Comments",
    directions: "Directions",
    showOnMap: "Show on map",
    details: "Details",
    /** Opens a Baidu Images search for the place (new tab). */
    photos: "Photos",
    photosTitle: "See photos on Baidu Images",
    /** Opens the restaurant's page in the MICHELIN Guide (new tab). */
    michelin: "Michelin Guide",
    michelinTitle: "Photos and the inspectors' notes in the MICHELIN Guide",
    why: "Why: ",
    whyNot: "Why not: ",
    showLocalName: "Show the local name",
    /** The same block when the trip has no separate local script (LOCAL_SCRIPT null): the English name and address. */
    nameAndAddress: "Name and address",
    /** Opens the name and address in large type, full screen (to show a driver). */
    fullScreen: "Full screen",
    more: "More",
    booked: (name: string) => `${name} booked`,
    via: (provider: string) => ` via ${provider}`,
    freeCancel: (date: string) => ` · free cancellation until ${date}`,
    suggestedBy: (name: string) => `Suggested by ${name}`,
    ruledOut: (date: string) => `Ruled out ${date}`,
    decidedOn: (date: string) => `Decided ${date}`,
    fromBacklog: "From Ideas",
    notes: "Notes",
  },
  /** Where an item came from (components/SourceLine.tsx). */
  source: {
    label: "Where this idea came from",
    types: { official: "Official", research: "Research", blog: "Blog", tiktok: "TikTok", instagram: "Instagram", youtube: "YouTube", group: "Group", idea: "Idea" },
    open: { tiktok: "Open TikTok", instagram: "Open Instagram", youtube: "Open YouTube", link: "Open link" },
    seeIdea: "See in Ideas",
    researchPage: "Research notes",
    chipTitle: (type: string, by?: string) => (by ? `${type} from ${by}` : type),
    /** The sentence at the top of a stop or item sheet. `name` and `date` may be missing. */
    via: { tiktok: "TikTok", instagram: "Instagram", youtube: "YouTube", blog: "a blog" },
    addedVia: (via: string, name?: string, date?: string) => `Added${name ? ` by ${name}` : ""}${date ? ` on ${date}` : ""} via ${via}`,
    ideaFrom: (name?: string, date?: string) => (name ? `Idea from ${name}${date ? ` on ${date}` : ""}` : `Idea added${date ? ` on ${date}` : ""}`),
    fromResearch: (name?: string, date?: string) => `Added${name ? ` by ${name}` : ""}${date ? ` on ${date}` : ""} from research`,
    fromOfficial: (source: string, name?: string, date?: string) => `Added${name ? ` by ${name}` : ""}${date ? ` on ${date}` : ""} from ${source}`,
    fromGroup: (date?: string) => `Decided by the group${date ? ` on ${date}` : ""}`,
    anOfficialSource: "an official source",
    michelin: "the MICHELIN Guide",
  },
  /** The local-name copy button (name / address). */
  copy: {
    name: "Name",
    address: "Address",
    copy: "Copy",
    nameCopied: "Name copied",
    addressCopied: "Address copied",
    failed: "Couldn't copy",
    copyName: "Copy name",
    copyAddress: "Copy address",
    copyNameAria: (text: string) => `Copy name ${text}`,
    copyAddressAria: (text: string) => `Copy address ${text}`,
  },

  // ---------------------------------------------------------------- docs
  docs: {
    guidesNotes: "Guides & notes",
    nothingWritten: "Nothing written yet",
    notesHint: "Notes for this section will show up here.",
    updated: (date: string) => `Updated ${date}`,
    offlineReadOnly: "Offline: read-only",
    previewReadOnly: "Preview: read-only",
    archivedReadOnly: "Archived: read-only",
    doneUndo: "Done (tap to undo)",
    markDone: "Mark done",
    progress: "Progress",
    onThisPage: "On this page",
    pages: "Pages",
  },

  // ---------------------------------------------------------------- section hubs
  hub: {
    toBook: (n: number) => `${n} to book`,
    /** Prepare's count: what is left for me before the trip (roadmap D.8) */
    leftBeforeGo: (n: number) => `${n} left before we go`,
    toVoteOn: (n: number) => (n === 1 ? "1 ballot" : `${n} ballots`),
    citiesToDecide: (n: number) => `${plural(n, "city", "cities")} to decide`,
    /** Hotels: nights on the trip with nowhere to sleep chosen yet (lib/stays-to-decide.ts) */
    nightsToDecide: (n: number) => `${plural(n, "night")} to decide`,
    stops: (n: number) => plural(n, "stop"),
    newIdeas: (n: number) => `${n} new`,
    /** Spend: "Did you pay for …?" prompts waiting for me */
    toRecord: (n: number) => `${n} to record`,
    needYourVote: (n: number) => `${n} need your answer`,
    exploreLede: "Everything we've researched, and what still needs deciding.",
    tripLede: "Bookings and money, plus the ideas and proposals between all of us.",
    /** After the trip: what is still to settle between the travelers (Spend). */
    toSettle: (n: number) => (n === 1 ? "1 payment to settle" : `${n} payments to settle`),
    /** Documents: what is new and what has a new version since my last visit, both (home.documents.newPart, updatedPart). */
    documentsNote: (a: string, b: string) => `${a} · ${b}`,
  },

  // ---------------------------------------------------------------- /destinations
  destinations: {
    lede: "The route, city by city, and the places we looked at and left out.",
    dayTrip: "Day trip",
    gateway: "Gateway",
    noCities: "No cities yet",
    noCitiesBody: "Cities show up here once we start picking the route.",
    routeMap: "Route map",
    theRoute: "The route",
    noRoute: "No route chosen yet",
    noRouteBody: "Chosen cities appear here in order.",
    alongTheWay: "Along the way",
    dayTripFrom: (city: string) => `Day trip from ${city}`,
    arrivalHub: "Arrival hub",
    showRouteMap: "Show route map",
    otherCities: "Other cities we considered",
    cityPage: "City page",
    weather: "Weather",
    hotels: "Hotels",
    food: "Food",
    do: "Do",
    shop: "Shop",
    stop: (n: number) => `Stop ${n}`,
    nights: (n: number) => plural(n, "night"),
    cityGuideFor: (city: string) => `${city} city guide`,
    cityGuide: "City guide",
    nothingPlanned: "Nothing planned here yet",
  },

  // ---------------------------------------------------------------- /destinations/:city
  city: {
    stay: "Stay",
    eat: "Eat",
    do: "Do",
    shop: "Shop",
    stations: "Stations & areas",
    allHotels: "All hotels",
    allFood: "All food",
    allExperiences: "All experiences",
    allShopping: "All shopping",
    mapOf: (city: string) => `Map of ${city}`,
    noPins: "No map pins yet",
    suggestChangeTo: (city: string) => `Suggest a change to ${city}`,
    weather: "Weather: ",
    whyNot: "Why not: ",
    nothingPlannedIn: (city: string) => `Nothing planned in ${city} yet`,
    nothingPlannedBody: "Hotels, restaurants and experiences will show up here once they're added.",
    filterByType: "Filter by type",
    showMap: "Show map",
    daysHere: "Days here",
    perNight: (price: string) => `${price}/night`,
    perPerson: (price: string) => `${price} pp`,
    needsBooking: "needs booking",
    nothingActive: "Nothing active here.",
    directionsTo: (name: string) => `Directions to ${name}`,
    showOnMap: (name: string) => `Show ${name} on the map`,
    guideLoadError: "Couldn't load the city guide. Check your connection and try again.",
    noGuide: (city: string) => `No guide for ${city} yet`,
    noGuideBody: "The trip owner's research notes on this city will appear here.",
    readGuide: "Read the full guide",
  },

  // ---------------------------------------------------------------- /hotels
  hotels: {
    lede: "Where to stay, city by city. Open a hotel to mark ★ Top pick: the group's favourites sit at the top.",
    topPick: "Top pick",
    dates: "Dates",
    room: "Room",
    sleeps: "Sleeps",
    checked: " (checked)",
    metro: "Metro",
    beds: "Beds",
    style: "Style",
    /** "8 Nov – 11 Nov · 3 nights · 3 adults, 1 room" */
    stayContext: (range: string, nights: number, adults: number, rooms: number) =>
      `${range} · ${plural(nights, "night")} · ${adults} adults, ${plural(rooms, "room")}`,
    checkPrice: (site: string, range: string, adults: number) => `Check price on ${site} · ${range} · ${adults} adults`,
    /** A city slept in twice, apart: its hotel groups. "night 1 · Tue 9 Feb" (a one-night stay) or "stay 2 · 12–14 Feb". */
    nightN: (n: number, day: string) => `night ${n} · ${day}`,
    stayN: (n: number, range: string) => `stay ${n} · ${range}`,
    /** An option without dates of its own, in a city with more than one stay. `stay` is "night 1 · Tue 9 Feb". */
    undatedStay: (stay: string) => `No dates of its own yet: listed and priced for ${stay}.`,
    good: "Good",
    notSoGood: "Not so good",
    emptyHint: "Hotels show up here as the trip owner researches each city.",
  },

  // ---------------------------------------------------------------- /food
  food: {
    lede: "Places to eat, city by city. Open one to mark ★ Top pick on what you want to eat.",
    tier: "Tier",
    seafood: "Seafood",
    dairyRisk: "Dairy risk",
    type: "Type",
    perPerson: "Per person",
    planned: "Planned",
    dishes: "Dishes",
    allOfUs: "all of us",
    diet: "Diet: ",
    emptyHint: "Restaurants show up here as we research each city.",
    dishesToTry: "Dishes to try",
    dishesIn: (n: number, city: string) => `${n} in ${city}`,
    dishesAcross: (n: number, cities: number) => `${n} across ${cities} cities`,
    dishesHint: "Tap a dish to see where we'd eat it.",
    otherCity: "Other",
  },

  // ---------------------------------------------------------------- /experiences
  experiences: {
    lede: "Tours, walks, tickets and sights. Open one for its price, its length and what to book ahead.",
    type: "Type",
    planned: "Planned",
    takes: "Takes",
    price: "Price",
    provider: "Provider",
    allOfUs: "all of us",
    emptyHint: "Experiences and events show up here as we research each city.",
  },

  // ---------------------------------------------------------------- /shopping
  shopping: {
    lede: "Markets, local makers and the main streets worth a wander. Check hours the week before.",
    what: "What",
    hours: "Hours",
    planned: "Planned",
    metro: "Metro",
    emptyHint: "Shops show up here as we research each city.",
  },

  // ---------------------------------------------------------------- the quick add (components/explore/QuickAdd.tsx)
  quickAdd: {
    open: "Add",
    openLabel: "Add to Explore",
    title: "Add to Explore",
    lede: "Add a place or an activity yourself. Everyone sees it in Explore at once and can react to it. Its details are filled in afterwards.",
    type: "What is it?",
    name: "Name",
    namePlaceholder: "Name of the place or event",
    city: "City",
    chooseCity: "Choose a city",
    mapLink: "Map link (optional)",
    mapLinkPlaceholder: "Paste a link from Apple Maps, Google Maps, Amap or another map",
    linkFound: "Found the spot. It will be on the map.",
    linkShort: "A short link. We will look up the spot when you add it.",
    linkNone: "No spot found in this link. You can still add it, but it will not be on the map yet.",
    nameRequired: "Write a name first.",
    cityRequired: "Choose a city first.",
    noCities: "The plan has no cities yet, so there is nowhere to add this.",
    loading: "Loading the plan…",
    loadFailed: "The plan could not be loaded. Close this and try again.",
    submit: "Add",
    adding: "Adding…",
    added: "Added. Everyone can see it in Explore now. Its details will follow.",
    addedPlotted: "Added, and placed on the map. Everyone can see it in Explore now. Its details will follow.",
    addedNotPlotted: "Added. Everyone can see it in Explore now, but we could not find a spot in that link, so it is not on the map yet.",
    failed: "That could not be added.",
    duplicate: (name: string) => `${name} is already in Explore for this city.`,
    duplicateInDraft: (name: string) => `${name} is already in the plan for this city, in a change that is not published yet, so it is not in Explore to open.`,
    openExisting: "Open it",
    addAnyway: "Add anyway",
  },

  // ---------------------------------------------------------------- an option added by hand, until its details are filled in (components/explore/JustAdded.tsx)
  justAdded: {
    mark: "New · details coming",
    markNotOnMap: "New · details coming · not on the map yet",
    sentence: "Just added. Its details are still being filled in.",
    sentenceNotOnMap: "Just added. Its details are still being filled in, and it is not on the map yet.",
  },
};
