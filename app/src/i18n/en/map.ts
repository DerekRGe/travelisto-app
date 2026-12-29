/** The Map page, every map's pins and pin card, and the Directions sheet. */
export const map = {
  lede: "Everything we've picked, plus the options.",
  /** Layer chips (they double as the legend). Keys are the layer ids. */
  layers: {
    hotels: "Hotels",
    food: "Food",
    experiences: "Experiences & events",
    pickups: "Tour pickups",
    stations: "Stations & airports",
    sights: "Sights",
    shopping: "Shopping",
  },
  layersLabel: "Layers",
  hotelOptions: "Hotel options",
  wholeTrip: "Whole trip",
  /** The one control for what the map shows (S-F15): the whole trip, one place, or one day. Its two groups. */
  scope: { places: "Places", days: "Days" },
  /** A row's group in the list under the map, for things in no city of the route. */
  elsewhere: "Elsewhere",
  /** "Trip map" / "Trip map: Dunemouth" */
  tripMap: (city?: string) => (city ? `Trip map: ${city}` : "Trip map"),
  nothingInLayers: "Nothing on the map for these yet.",
  pickLayer: "Choose a kind of place to show it on the map.",

  // Any map
  map: "Map",
  browse: (n: number) => `Browse ${n} map locations`,
  /** The edge chip of a pin outside the view (a flight's far end). */
  showFarPin: (name: string) => `${name}, off the map. Show everything`,
  /** The whole-trip map's flights there and back: the places off the route, and the line under the map while one is under way. */
  journey: {
    from: "Flights leave from here",
    connection: "Change of planes",
    /** "Everyone: Flying from Faraway to Testport" (the second part is the family Now page's words). */
    inAir: (who: string, what: string) => `${who}: ${what}`,
    estimate: "The open ring is where the planned times put them now.",
  },
  /** A day map's point where a line starts or ends with no stop there (last night's hotel). */
  start: "Start",
  end: "End",
  loadFailed: "The map couldn't load. Check your connection; Directions on each item still opens your maps app.",
  /** MapLibre's own control text (zoom buttons, gesture hints, attribution). */
  controls: {
    "AttributionControl.ToggleAttribution": "Toggle attribution",
    "AttributionControl.MapFeedback": "Map feedback",
    "Map.Title": "Map",
    "Marker.Title": "Map marker",
    "NavigationControl.ResetBearing": "Drag to rotate map, click to reset north",
    "NavigationControl.ZoomIn": "Zoom in",
    "NavigationControl.ZoomOut": "Zoom out",
    "Popup.Close": "Close popup",
    "CooperativeGesturesHandler.WindowsHelpText": "Use Ctrl + scroll to zoom the map",
    "CooperativeGesturesHandler.MacHelpText": "Use ⌘ + scroll to zoom the map",
    "CooperativeGesturesHandler.MobileHelpText": "Use two fingers to move the map",
  } as Record<string, string>,

  // Pin card
  voting: "Options",
  bookedBy: (names: string) => `Booked by ${names}`,
  /** Tooltip on a real price: "€680/night · Quoted by Blair, 3 Oct" */
  quotedBy: (price: string, user: string, when: string) => `${price} · Quoted by ${user}, ${when}`,
  /** Next to a real price: "by Blair" */
  byUser: (user: string) => `by ${user}`,
  estimateTitle: "Estimate, no real price yet",
  est: "est.",
  directions: "Directions",
  seeDetails: "See details",

  // Pin card kind line and links
  kind: {
    hotel: "Hotel",
    food: "Food",
    /** "Food · fish and chips" */
    foodWith: (cuisine: string) => `Food · ${cuisine}`,
    experience: "Experience",
    shopping: "Shopping",
    transport: "Transport",
    city: "City",
  },
  /** Experience sub-kinds, one of each (keys are the data's kind ids). */
  expKind: {
    sight: "Sight",
    tour: "Tour",
    driver: "Driver",
    ticket: "Ticket",
    show: "Show",
    activity: "Activity",
  } as Record<string, string>,
  /** places.csv kinds (keys are the data's kind ids). */
  placeKind: {
    station: "Station",
    airport: "Airport",
    area: "Area",
    sight: "Sight",
    hotel: "Hotel",
    pickup: "Tour pickup",
    other: "Place",
  } as Record<string, string>,
  nights: (n: number) => `${n} night${n === 1 ? "" : "s"}`,
  openOn: (site: string) => `Open on ${site}`,
  checkPriceOn: (site: string) => `Check price on ${site}`,

  // Directions sheet
  dir: {
    title: "Directions",
    addressCopied: "Address copied",
    nameCopied: "Name copied",
    copyFailed: "Couldn't copy",
    showOnMap: "Show on map",
    /** "Open in Google Maps": a map app by name */
    openIn: (app: string) => `Open in ${app}`,
    amapHint: "Works where Google Maps doesn't",
    googleMaps: "Google Maps",
    appleMaps: "Apple Maps",
    copyAddress: "Copy address",
    copyName: "Copy name",
    showDriver: "Show driver",
    showDriverHint: "Big text for a taxi driver",
    noLocation: "We don't have a location for this place yet.",
    /** The driver card's label: "Show driver: Lake House" */
    driverCard: (name: string) => `Show driver: ${name}`,
    /** Under the driver card, what its local-language line says. */
    takeMeHere: "Please take me here",
  },
  /** The day picker: Whole trip or one itinerary day. */
  day: {
    label: "Show on the map",
    prev: "Previous day",
    next: "Next day",
    /** "Wed 10 Feb · Ridgeview" */
    option: (day: string, city: string) => (city ? `${day} · ${city}` : day),
    /** Today's entry: "Wed 10 Feb · Ridgeview (today)" */
    today: (label: string) => `${label} (today)`,
    /** The Day page's link to this page on that day. */
    openInMap: "Open in Map",
  },
  /** What to lay over a picked day: researched places in its city that aren't on it yet. */
  overlays: { label: "Show nearby", sights: "Sights & experiences" },
  dayMap: (day: string) => `Map of ${day}`,
  noDayPins: "Nothing on this day has a place on the map.",
  /** The day's stops the map can't place: "Not on the map: 2. Coffee somewhere · 5. Free time" */
  notOnMap: (list: string) => `Not on the map: ${list}`,
  /** Live location: asked only when tapped, then it follows you while the page is open. */
  here: {
    locate: "Show where I am",
    recentre: "Back to where I am",
    locating: "Finding you…",
    you: "You",
    useMine: "Use my location",
    off: "Stop using my location",
    denied: "Location is off for this app. Turn it on in your phone's settings to see where you are.",
    unavailable: "Still looking for you. Try outside, or wait a minute.",
    unsupported: "This browser can't share your location.",
  },
  /** The list under the map. */
  near: {
    nearYou: "Near you",
    nearPlan: "Near the plan",
    onMap: "On the map",
    byYou: "Nearest to you first.",
    byPlan: "Nearest to this day's stops first.",
    byCity: (city: string) => `Nearest to the middle of ${city} first.`,
    unsorted: "Turn on your location to sort by distance.",
    showAll: (n: number) => `Show all ${n}`,
    stop: (n: number) => `Stop ${n}`,
    optional: "Optional",
    skipped: "Skipped",
    walk: (min: number) => `${min} min walk`,
    ride: (min: number) => `${min} min by taxi or bus`,
    /** In the pin card: "350 m from you" */
    fromYou: (distance: string) => `${distance} from you`,
    /** "1.2 km from stop 3, Yu Garden" */
    fromStop: (distance: string, n: number, name: string) => `${distance} from stop ${n}, ${name}`,
    fromHotel: (distance: string) => `${distance} from the hotel`,
  },
  /** Adding a place from the map to the picked day. */
  add: {
    button: "Add to this day",
    /** Later days: a suggestion for the group instead. */
    suggest: "Suggest adding it",
  },
};
