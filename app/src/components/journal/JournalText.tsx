/**
 * Words from the journal (a post, a caption, a reply) in the reader's language (post-trip F3). Translated once when
 * written; a quiet "Translated · See original" switches every post back, and the choice is remembered.
 */
import { Languages } from "lucide-react";
import { t, useLang } from "@/i18n";
import { readerText, useShowOriginal } from "@/lib/journal-social";
import type { Lang } from "@/shared/api";

export function useJournalText(text: string, written: Lang | null | undefined, translations: Partial<Record<Lang, string | undefined>> | undefined) {
  const { lang } = useLang();
  const [original, setOriginal] = useShowOriginal();
  return { ...readerText(text, written, translations, lang, original), reader: lang, original, setOriginal };
}

/** The switch under translated words. Renders nothing when there's no translation to switch to. */
export function TranslatedToggle({ available, translated, setOriginal, className }: { available: boolean; translated: boolean; setOriginal: (on: boolean) => void; className?: string }) {
  if (!available) return null;
  const j = t.journal;
  return (
    <p className={className ?? "text-xs text-ink-3"}>
      <Languages size={12} aria-hidden className="mr-1 inline align-[-1px]" />
      {translated ? j.translated : j.original} ·{" "}
      <button type="button" className="hit underline decoration-line-strong underline-offset-2 hover:text-ink" onClick={() => setOriginal(translated)}>
        {translated ? j.seeOriginal : j.seeTranslation}
      </button>
    </p>
  );
}

/** A post's words as a paragraph, with the switch underneath. */
export function JournalText({ text, lang, translations, className }: { text: string; lang: Lang | null | undefined; translations?: Partial<Record<Lang, string | undefined>>; className?: string }) {
  const shown = useJournalText(text, lang, translations);
  if (!text.trim()) return null;
  return (
    <div className="space-y-0.5">
      <p lang={shown.translated ? shown.reader : (shown.from ?? undefined)} className={className ?? "whitespace-pre-wrap text-ink"}>
        {shown.text}
      </p>
      <TranslatedToggle available={shown.available} translated={shown.translated} setOriginal={shown.setOriginal} />
    </div>
  );
}
