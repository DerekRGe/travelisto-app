/**
 * What the Worker's timer writes in words a person reads (worker/timer.ts): an idea's closing sentence and a published version's
 * summary, in the trip's first language, as the routine writes them in plain words. Fixed sentences only: nothing a person typed is
 * copied into them, and nothing names a trip, a place or a person.
 */
import type { Lang } from "../src/shared/languages";
import { tripSettings } from "../src/shared/trip-settings";

type L = Record<Lang, string>;

const WORDS = {
  /** A proposal the trip owner asked changes on closed: the ideas it carried are declined. */
  ownerDeclined: { en: "The trip owner asked for changes, so this was not added to the plan.", "es-MX": "El organizador del viaje pidió cambios, así que esto no se agregó al plan." },
  /** A look or icon the trip owner approved is already set: the ideas it carried are done. */
  ownerApproved: { en: "The trip owner approved it, and it is already set up.", "es-MX": "El organizador del viaje lo aprobó y ya está aplicado." },
  /** The summary of a plan version the timer published after lining the plan up with bookings. */
  bookingsSummary: { en: "Lined the plan up with new bookings", "es-MX": "Se ajustó el plan a las reservas nuevas" },
  /** The summary of a plan version the timer published after folding finished days' changes in. */
  daysSummary: { en: "Added the group's changes to days that are over", "es-MX": "Se agregaron los cambios del grupo a los días que ya pasaron" },
} satisfies Record<string, L>;

export type TimerWord = keyof typeof WORDS;

/** The sentence, in the trip's first language (English when it has none the app knows). */
export function timerWord(word: TimerWord): string {
  const lang = tripSettings().languages[0] as Lang | undefined;
  return WORDS[word][lang ?? "en"] ?? WORDS[word].en;
}
