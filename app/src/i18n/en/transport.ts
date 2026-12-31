/** /transport and the leg card (also on the day page). */
const s = (n: number, one: string, many: string) => (n === 1 ? one : many);

export const transport = {
  details: "Details",
  lede: "Flights, ferries, rental cars and transfers.",
  /** Leg kinds (data ids stay English). */
  kinds: {
    flight: "Flight",
    hsr: "High-speed rail",
    train: "Train",
    car: "Car",
    transfer: "Transfer",
    metro: "Metro",
    bus: "Bus",
    boat: "Boat",
  } as Record<string, string>,
  noLegs: "No legs yet",
  noLegsBody: "Flights and drives show up here as we plan the route.",
  byDate: "By date",
  mapLabel: "Inter-city routes",
  notDecided: "Not decided yet",
  hiddenLegs: (n: number) => `${n} international ${s(n, "leg", "legs")} not on the map`,
  nothingToMap: "Nothing to map yet",
  nothingToMapBody: "No inter-city legs have locations.",
  showRejected: "Show rejected",
  undecidedOptions: (n: number) => `Not decided yet: ${n} options`,
  salesSoon: "Sales open soon",
  option: "option",
  inDays: (n: number) => `in ${n} ${s(n, "day", "days")}`,
  onSaleNow: "On sale now",
  /** Leg card */
  allTravelers: "Everyone",
  /** Named travelers on a leg: "Blair & Casey" */
  travelers: (names: string[]) => names.join(" & "),
  salesOpenIn: (n: number, date: string) => `Sales open in ${n} ${s(n, "day", "days")} — ${date}`,
  onSaleSince: (date: string) => `On sale since ${date}`,
  party: (n: number) => `${n} ${s(n, "person", "people")}`,
  /** Arrives n days later: " (+1d)" */
  nextDay: (n: number) => ` (+${n}d)`,
  /** Arrives n days earlier than it leaves (across the date line): " (-1d)" */
  previousDay: (n: number) => ` (\u2212${n}d)`,
  times: "Times",
  duration: "Duration",
  class: "Class",
  price: "Price",
  perPerson: (price: string) => `${price} pp`,
  stillToBook: (names: string[]) => `Still to book: ${names.join(" & ")}`,
  more: "More",
  less: "Less",
  /** Journey (a leg's flights or trains, one by one) */
  journey: "Journey",
  /** Between two flights: "2h15 connection in Faraway" */
  connection: (time: string, place: string) => `${time} connection in ${place}`,
  /** "T1" → "Terminal 1", "M" → "Terminal M" */
  terminal: (t: string) => `Terminal ${t}`,
  /** Arrives on a later day than it leaves: "+1 day" (screen readers; the card shows "+1") */
  laterDay: (n: number) => `${n} ${s(n, "day", "days")} later`,
  /** Lands on an earlier day than it leaves (an eastward flight over the date line): screen readers; the card shows "-1" */
  earlierDay: (n: number) => `${n} ${s(n, "day", "days")} earlier`,
  /** A time's zone, for a tooltip and screen readers: "Pacific Standard Time, UTC-8" */
  zoneTitle: (name: string, offset: string) => `${name}, ${offset}`,
  /** Said once under a journey whose time zones are not all known: its times are local to each airport */
  durationUnknown: "Times are local to each place. How long each flight takes is not known.",
  /** Leg card: confirmation numbers, with a link to the booking */
  refs: "Confirmation",
  bookingDetails: "Booking details",
  /** On a drive that uses a hire car: "Part of the car booking: Midhaven → Faraway" (links to that booking) */
  partOf: (kind: string, route: string) => `Part of the ${kind} booking: ${route}`,
};
