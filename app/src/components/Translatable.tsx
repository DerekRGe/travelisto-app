/**
 * Something a person wrote (a comment, an idea, a question), with a "Translate" / "Traducir" link when
 * it's in the other language from the reader's. Nothing is translated until someone taps (phase 4 of
 * docs/spanish-plan.md); "See original" switches back.
 *
 *   <Translatable kind="comment" id={c.id} text={c.body}>{(text) => <p>{text}</p>}</Translatable>
 *   <p>Question: <Translatable inline kind="backlog" id={item.id} field="resolution_note" text={note} /></p>
 */
import { Languages } from "lucide-react";
import { useState, type ReactNode } from "react";
import { lang as currentLang, t, useLang } from "@/i18n";
import { cachedTranslation, detectLang, translateText, TranslationRefused, type TranslateRequest } from "@/lib/translate";
import { toast } from "@/lib/toast";

interface Props extends Omit<TranslateRequest, "to"> {
  text: string;
  /** Render the text (block layouts); the link goes underneath. */
  children?: (text: string) => ReactNode;
  /** Text and link flow inside the parent's paragraph. */
  inline?: boolean;
}

export function Translatable({ text, children, inline, ...req }: Props) {
  const { lang } = useLang();
  const request = { ...req, to: lang };
  const [showing, setShowing] = useState<"original" | "translated">("original");
  const [busy, setBusy] = useState(false);
  const from = detectLang(text);
  const offer = !!from && from !== lang;
  const translated = cachedTranslation(request, text);
  const shown = showing === "translated" && translated ? translated : text;

  const toggle = async () => {
    if (showing === "translated") return setShowing("original");
    setBusy(true);
    try {
      await translateText(request, text);
      if (currentLang() === lang) setShowing("translated");
    } catch (e) {
      toast.error(e instanceof TranslationRefused ? t.common.translateRefused : t.common.translateFailed);
    } finally {
      setBusy(false);
    }
  };

  const link = offer && (
    <button
      type="button"
      onClick={toggle}
      disabled={busy}
      className="hit inline-flex items-center gap-1 align-baseline text-xs text-ink-3 underline decoration-line-strong underline-offset-2 hover:text-ink disabled:opacity-60"
    >
      <Languages size={12} aria-hidden />
      {showing === "translated" ? t.common.seeOriginal : busy ? t.common.translating : t.common.translate}
    </button>
  );
  const body = <span lang={showing === "translated" ? lang : (from ?? undefined)}>{shown}</span>;

  if (inline)
    return (
      <>
        {body}
        {link && <> {link}</>}
      </>
    );
  return (
    <>
      {children ? children(shown) : body}
      {link && <div className="mt-0.5">{link}</div>}
    </>
  );
}
