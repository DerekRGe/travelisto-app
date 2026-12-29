import { LanguagePicker } from "@/components/ui/LanguagePicker";
import { portalApi } from "./api";
import { langHref, PORTAL_LANGS, type PortalLang, portalLang, text } from "./text";

/**
 * The portal's language, as buttons in the header beside the account button (roadmap U.2; no menu to open). Choosing saves the
 * language to the account, so it follows the person into their trips, then reloads the page in it (the Worker writes the language
 * into the page). If the save fails the page still changes language: it is the person's choice for what they are reading now.
 */
export function LanguageSwitch({ go = (href: string) => location.assign(href) }: { go?: (href: string) => void }) {
  const pick = (l: PortalLang) => {
    if (l === portalLang()) return;
    const done = () => go(langHref(l));
    void portalApi.saveLang(l).then(done, done);
  };
  return <LanguagePicker langs={PORTAL_LANGS} value={portalLang()} onChange={pick} label={text().portal.languageLabel} compact phoneCodes />;
}
