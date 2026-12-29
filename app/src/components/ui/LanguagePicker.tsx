import { nativeName, shortName, type Lang } from "@/shared/languages";
import { Segmented } from "./Segmented";

/** Up to this many languages are buttons; more are a dropdown (roadmap 5.14). */
export const MAX_BUTTON_LANGUAGES = 3;

/**
 * The interface-language picker: buttons for up to three languages, a dropdown of native names above. The names come from the
 * languages registry (src/shared/languages.ts), so no screen carries its own. `compact` shows each name without its region
 * ("Español"), the full name staying its accessible name.
 */
export function LanguagePicker({ langs, value, onChange, label, compact = false, phoneCodes = false }: { langs: readonly Lang[]; value: Lang; onChange: (l: Lang) => void; label: string; compact?: boolean; /** On a phone (under 640px) each button reads its two-letter code ("EN", "ES"), so the header keeps one row; the full name stays its accessible name. */ phoneCodes?: boolean }) {
  if (langs.length <= MAX_BUTTON_LANGUAGES) {
    return <Segmented label={label} value={value} onChange={onChange} options={langs.map((l) => ({ id: l, label: phoneCodes ? <><span className="sm:hidden">{l.split("-")[0].toUpperCase()}</span><span className="hidden sm:inline">{shortName(l)}</span></> : compact ? shortName(l) : nativeName(l), ariaLabel: compact || phoneCodes ? nativeName(l) : undefined, lang: l }))} />;
  }
  return (
    <select aria-label={label} className="field w-auto" value={value} onChange={(e) => onChange(e.target.value as Lang)}>
      {langs.map((l) => (
        <option key={l} value={l} lang={l}>
          {nativeName(l)}
        </option>
      ))}
    </select>
  );
}
