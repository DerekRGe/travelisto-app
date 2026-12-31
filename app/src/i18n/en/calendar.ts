/**
 * The itinerary's week view (issue 73): a time grid of the trip's days. Nothing here names a trip or a person: days, times, names and
 * reasons are filled in at run time. The switch's own words (List, Calendar) are in `availability.calendar`.
 */
export const calendar = {
  heading: "Trip calendar",
  /** Shown to travelers, who see unavailable hours: how to read the two kinds of box. */
  legend: "Boxes are the plan, at the trip's local time. A box with a plane is a flight, drawn in the time zone you chose. Striped strips are hours someone can't join; tap one to read it.",
  legendFollower: "Boxes are the plan, at the trip's local time. A box with a plane is a flight, drawn in the time zone you chose.",
  gridLabel: (range: string) => `Calendar, ${range}`,
  /** Under the grid. `trip`: the trip's zone as a short name ("WET"); `chosen`: the place the selected zone is named after ("Sydney"). */
  zoneNote: (trip: string, chosen: string) => `Times are 24-hour. Plan items are in the trip's local time${trip ? ` (${trip})` : ""}. Flights are shown in ${chosen} time.`,
  /** The zone selector above the grid. */
  zoneLabel: "Show flights in",
  /** On the selector itself, before the zone it shows: "Flights: WET". */
  zoneShown: "Flights",
  /** Over the hours: the plan is on the place's own clock, whatever zone the flights are shown in. */
  localTime: "Local time",
  /** The first option: the zone this phone or computer is set to. `zone`: "Sydney (UTC+11)". */
  zoneDevice: (zone: string) => `This device: ${zone}`,
  zoneGroupTrip: "Zones on this trip",
  zoneGroupAll: "All zones",
  /** The ? beside the calendar's bar: opens how to read the boxes. */
  helpLabel: "About this calendar",
  /** The zone named after its place, on a flight box: "Sydney time". */
  zoneName: (place: string) => `${place} time`,
  /** On a flight box: take-off, landing and length. "00:15 → 05:45 · 5h30"; an end on another date than the column carries it. */
  flightTimes: (from: string, to: string, length: string) => `${from} → ${to} · ${length}`,
  /** A flight box, read aloud: "Sat 16 Jan: flight, 00:15 to 05:45 in Sydney time, 5h30. TT101, FAR to TST". */
  flightLabel: (day: string, from: string, to: string, zone: string, length: string, route: string) => `${day}: flight, ${from} to ${to} in ${zone}, ${length}. ${route}`,
  /** "TT101, FAR to TST"; either end may be unknown. */
  flightRoute: (number: string, from: string, to: string) => [number, from && to ? `${from} to ${to}` : from || to].filter(Boolean).join(", "),
  /** The gap between two connecting flights. */
  wait: (length: string) => `Wait ${length}`,
  /** A plan box for a flight whose length cannot be worked out (a zone unknown). */
  lengthUnknown: "Flight length not known",
  /** The column of a date the trip does not have a day for, which a flight in the chosen zone falls on. */
  outsideTrip: "Outside the trip",
  anyTime: "Any time",
  anyTimeLabel: (day: string) => `${day}, any time`,
  nothingThesePlanned: "Nothing planned on these days.",
  openDay: (day: string) => `Open ${day}`,
  earlier: "Earlier days",
  later: "Later days",
  /** "1 of 2". */
  page: (n: number, of: number) => `${n} of ${of}`,
  /** A plan box, read aloud: "Thu 11 Feb, 09:30 to 11:00: Old market". */
  stopLabel: (day: string, range: string, title: string) => `${day}, ${range}: ${title}`,
  /** The same box when someone can't be there. */
  stopLabelClash: (day: string, range: string, title: string, names: string) => `${day}, ${range}: ${title}. ${names} unavailable`,
  /** An unavailable strip, read aloud: "Blair unavailable on Thu 11 Feb, 12:30 to 17:00: Work". */
  awayLabel: (name: string, day: string, range: string, reason: string) => `${name} unavailable on ${day}, ${range}${reason ? `: ${reason}` : ""}`,
  /** On a plan box: who can't be there. "Blair, Casey unavailable". */
  clash: (names: string) => `${names} unavailable`,
  closeDetail: "Close",
  hours: (from: string, to: string) => `${from} to ${to}`,
};
