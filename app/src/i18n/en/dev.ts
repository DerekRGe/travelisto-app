/**
 * The local preview's developer bar (roadmap O.2 and O.3). It is drawn only on a developer's own machine, where the Worker allows it
 * (worker/dev.ts); a deployed app has none of it. The words are here anyway: every word a person can see is in the catalogue.
 * Nothing names a trip, a place or a person: names come from the seeded accounts.
 */
export const dev = {
  title: "Preview tools",
  dayLabel: "Day",
  deviceLabel: "Device",
  accountLabel: "Signed in as",
  /** The trip switch: one entry per made-up trip the preview seeded (fixtures/trips/). */
  tripLabel: "Trip",
  /** The one line shown while the bar is closed. */
  summary: (day: string, device: string, account: string, theme: string, extras: string[]) =>
    [`Preview · Day: ${day} · Device: ${device} · Signed in as: ${account} · Theme: ${theme}`, ...extras].join(" · "),
  change: "Change",
  closeBar: "Done",
  hint: "Only on this machine. A frame shows the size, not the phone's browser: no touch, no Safari. Text size and colour vision are simulations.",
  themeLabel: "Theme",
  theme: { system: "System", light: "Light", dark: "Dark" },
  textLabel: "Text size",
  textPct: (n: number) => `${n}%`,
  textSummary: (n: number) => `Text ${n}%`,
  motionLabel: "Motion",
  motionOn: "Reduced motion",
  visionLabel: "Colour vision",
  vision: { none: "Normal", protanopia: "Protanopia", deuteranopia: "Deuteranopia", tritanopia: "Tritanopia", greyscale: "Greyscale" },
  phase: {
    real: "Real day",
    planning: "Planning",
    "final-week": "Final week",
    trip: "On the trip",
    after: "After the trip",
  },
  chosenDay: "Date",
  chosenDayText: (mode: string, date: string) => `${mode} (${date})`,
  dayFailed: "The day could not be changed.",
  thisWindow: "This window",
  rotate: "Rotate",
  portrait: "Portrait",
  landscape: "Landscape",
  frameTitle: (name: string) => `The app as it looks on ${name}`,
  frameCaption: (name: string, size: string) => `${name} · ${size}`,
  admin: "Platform admin",
  notMember: "Not on this trip",
  accountFailed: "The account could not be changed.",
};
