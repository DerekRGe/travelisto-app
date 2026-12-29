/** The invite a traveler can send a relative by hand: the join link, how to sign in, the Home Screen, the help page. In the relative's language. */
import type { FamilyInvite, Lang } from "../src/shared/api";
import type { Env } from "./env";
import { tripSettings } from "../src/shared/trip-settings";
import { authText } from "./auth-instance";
import { INVITATION_DAYS } from "./accounts";
import { currentOrigin } from "./trip-context";

/** The app's own address: the APP_URL variable when a deployment sets one, else the address this trip is being reached at. */
export const appLink = (env: Env) => (env.APP_URL?.trim() || currentOrigin() || "").replace(/\/+$/, "");

/**
 * `link` is the invitation's own link (it carries the one-time token). Without one (the member is waiting for a second
 * traveler's approval, so no invitation exists yet) the message says an email will follow.
 */
export function inviteFor(env: Env, who: { name: string }, lang: Lang, by: string, link: string | null): FamilyInvite {
  const t = authText(lang).familyInvite;
  const country = tripSettings().country;
  // The sign-in help page is one page for the whole deployment (the HELP_URL variable), not a fact about a trip. Without it the line is left out.
  const help = env.HELP_URL?.trim() || null;
  return {
    lang,
    link: link ?? appLink(env),
    subject: t.subject(by, country),
    text: link ? t.text(who.name, by, country, link, INVITATION_DAYS, help) : t.pendingText(who.name, by, country),
  };
}
