/**
 * The assistant's name (src/lib/assistant.ts) as something to tap: it opens a short sheet saying who Robotita is and what it does.
 *
 *   <AssistantName />                                  Robotita, a button
 *   withAssistantName("Added by Robotita on Tue", true)   the sentence, with the name as that button
 */
import { type ReactNode, useState } from "react";
import { createPortal } from "react-dom";
import { t } from "@/i18n";
import { ASSISTANT_DISPLAY_NAME } from "@/lib/assistant";
import { useOptionalPeople } from "@/lib/people";
import { ASSISTANT_PRODUCTS } from "@/shared/assistants";
import { ASSISTANT } from "@/shared/plan/people";
import { Avatar } from "./Avatar";
import { Dialog } from "./Dialog";

/** `avatar`: the robot drawing before the name, where no avatar sits beside it already. */
export function AssistantName({ className, avatar = false }: { className?: string; avatar?: boolean }) {
  const [open, setOpen] = useState(false);
  const a = t.common.assistant;
  // Unknown until the trip's state has loaded, or from an older Worker: the sheet then names no AI.
  const assistant = useOptionalPeople()?.state?.triage?.assistant;
  return (
    <>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setOpen(true);
        }}
        aria-haspopup="dialog"
        // h-auto: in a grid list this name can be its row's only element, which index.css stretches to the row (cards); in a sentence that
        // pushed the words out of their box.
        className={className ?? "hit -my-1 inline-flex h-auto! items-baseline gap-1 py-1 font-medium underline decoration-line-strong underline-offset-2 hover:text-ink"}
      >
        {avatar && <Avatar name={ASSISTANT} size={16} className="self-center" decorative />}
        {ASSISTANT_DISPLAY_NAME}
      </button>
      {/* The sheet goes to the end of <body>: the name sits in sentences (a <p>), and a <dialog> inside a paragraph is invalid HTML. */}
      {createPortal(
        <Dialog
          open={open}
          onClose={() => setOpen(false)}
          title={
            <span className="inline-flex items-center gap-2">
              <Avatar name={ASSISTANT} size={28} decorative />
              {a.title(ASSISTANT_DISPLAY_NAME)}
            </span>
          }
        >
          <div className="flex flex-col gap-3 pb-2 text-copy text-ink-2">
            <p>{a.who(ASSISTANT_DISPLAY_NAME, assistant && ASSISTANT_PRODUCTS[assistant])}</p>
            <p>{a.what}</p>
            <p>{a.owner}</p>
          </div>
        </Dialog>,
        document.body,
      )}
    </>
  );
}

/**
 * A sentence that names the assistant, with that name as the tappable `AssistantName` (the first time it appears). `byAssistant`: the
 * sentence's author really is the assistant (so a traveler who happens to share the name is never turned into it).
 */
export function withAssistantName(text: string, byAssistant: boolean): ReactNode {
  const at = byAssistant ? text.indexOf(ASSISTANT_DISPLAY_NAME) : -1;
  if (at < 0) return text;
  return (
    <>
      {text.slice(0, at)}
      <AssistantName avatar />
      {text.slice(at + ASSISTANT_DISPLAY_NAME.length)}
    </>
  );
}
