/**
 * The short named set of controls that may show an icon alone (roadmap D.11, W-F19). Every other button and link shows
 * its word at every width: a relative who is not comfortable with apps reads "Filter", "Map", "Directions", not a picture.
 *
 * A control in the set carries `{...iconOnly("<name>")}` (which writes `data-icon-only`), an accessible name
 * (`aria-label`) and a tooltip (`title`) saying the same thing. `app/src/components/ui/iconOnly.test.ts` reads every
 * component and fails on an icon-only control outside the set or missing either name; DESIGN.md → Components → Buttons
 * lists the set for people.
 *
 *   <button type="button" onClick={onClose} aria-label={t.common.close} title={t.common.close} {...iconOnly("close")}>
 *     <X size={18} aria-hidden />
 *   </button>
 */
export const ICON_ONLY = {
  close: "× in a sheet's, a card's or a message's corner: closes it",
  previous: "‹ beside a list, a day or a month: the one before",
  next: "› beside a list, a day or a month: the one after",
  help: "a ? beside a bar: opens a short note that explains it",
  move: "a drag handle, or ↑ ↓, on a row of a list being put in order",
  remove: "× or a bin on one row of something you are editing: takes that row out",
  clear: "× inside a search field: empties it",
  send: "↑ at the end of a comment field: sends what was typed",
  locate: "the crosshair on a map: shows where I am",
  pin: "a place's mark on a map: named after the place",
  // The frame around every page (roadmap D.15): the 56px phone header's two controls sit where a word does not fit, and they
  // are the same on every page, so they are learned once. The sidebar's Settings, Help and Feedback are rows with their words
  // (2026-12-07), and a follower's phone header says "Settings" in words: they have no More tab to find it in.
  search: "the magnifier in the phone header: opens search",
  account: "a traveler's avatar in the phone header: opens Settings (also a named row in More)",
  add: "the + in the phone header: adds the one thing the page is for (Spend: a spend), where every other page has the app's Add",
  // The itinerary's header on a phone (2026-12-10): its actions have to sit on one line at 360px, so the two secondary ones
  // are pictures there and words from 640px. Each keeps its whole phrase as its name and tooltip.
  suggest: "the speech-bubble in the itinerary's header on a phone: suggests a change (the words from 640px)",
  hours: "the clock in the itinerary's header on a phone, with how many there are: opens the unavailable hours (the words from 640px)",
  // The document reader (roadmap F.5): a PDF's own link is words on the drawn page, and the control is the clear area laid over them.
  pageLink: "the area of a link on a page of a PDF: goes where the file's link goes",
} as const;

export type IconOnlyName = keyof typeof ICON_ONLY;

/** Marks a control as one of the set: `{...iconOnly("close")}`. A name outside the set does not type-check. */
export const iconOnly = (name: IconOnlyName) => ({ "data-icon-only": name });
