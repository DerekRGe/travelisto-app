/**
 * The trip profile's text where no assistant runs (roadmap G.9): `profile` with the sentences that promise planning help replaced. The
 * trip's profile page and the portal's setup form both show it, each with its own way to the catalogue.
 *   handProfile(t.profile, t.byHand.profile)
 */
import type { byHand } from "@/i18n/en/byHand";
import type { profile } from "@/i18n/en/profile";

type Profile = typeof profile;

export const handProfile = (p: Profile, h: (typeof byHand)["profile"]): Profile => ({
  ...p,
  lede: h.lede,
  notesHelp: h.notesHelp,
  resources: { ...p.resources, lede: h.resourcesLede, panelLede: h.resourcesPanelLede },
  sources: { ...p.sources, title: h.sourcesTitle, lede: h.sourcesLede, addressHelp: h.sourcesAddressHelp },
});
