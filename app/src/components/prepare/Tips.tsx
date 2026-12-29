/**
 * Prep tips (data/prep-tips.csv) as short cards: a kind chip (Do / Avoid / Good to know), one or two
 * sentences, the source, and "New" for a week. Fix tips are numbered steps behind a tap; phrase tips
 * show the Chinese large, to hold up to someone.
 *
 *   <TipCards tips={tips} today={today} showTopic />
 *   <FixCards tips={fixes} />  <PhraseCards tips={phrases} />
 */
import clsx from "clsx";
import { Copy, ExternalLink } from "lucide-react";
import { useState } from "react";
import type { PrepTip } from "@/shared/schema";
import { t } from "@/i18n";
import { Disclosure } from "@/components/Disclosure";
import { fmtDate } from "@/lib/dates";
import { isNewTip } from "@/lib/prep";
import { topicLabel } from "./topics";

const KIND_TONE: Record<string, string> = {
  do: "bg-positive-soft text-positive",
  avoid: "bg-accent-soft text-accent",
  know: "bg-highlight-soft text-highlight",
};

function Source({ tip }: { tip: PrepTip }) {
  const label = t.prepare.source[tip.source_type] ?? tip.source_type;
  const text = tip.added_by && tip.source_type !== "official" && tip.source_type !== "research" ? t.prepare.sourceFrom(label, tip.added_by) : label;
  const checked = tip.checked ? ` · ${t.prepare.checkedOn(fmtDate(tip.checked))}` : "";
  return tip.source_url ? (
    <a href={tip.source_url} target="_blank" rel="noopener noreferrer" className="hit -my-1 inline-flex items-center gap-1 py-1 underline-offset-2 hover:text-ink-2 hover:underline">
      {text}
      {checked}
      <ExternalLink size={12} aria-hidden />
    </a>
  ) : (
    <span>
      {text}
      {checked}
    </span>
  );
}

export function TipCards({ tips, today, showTopic = false, heading: Heading = "h3" }: { tips: PrepTip[]; today: string; showTopic?: boolean; /** h2 when the cards sit straight under the page title. */ heading?: "h2" | "h3" }) {
  return (
    <ul className="grid gap-2.5 sm:grid-cols-2">
      {tips.map((tip) => (
        <li key={tip.id} className="card grid content-start gap-1.5 px-4 py-3">
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className={clsx("rounded-full px-2 py-0.5 font-semibold", KIND_TONE[tip.kind] ?? "bg-sunken text-ink-2")}>{t.prepare.kind[tip.kind]}</span>
            {isNewTip(tip, today) && <span className="rounded-full bg-accent px-2 py-0.5 font-semibold text-on-accent">{t.prepare.newTag}</span>}
            {showTopic && <span className="text-ink-3">{topicLabel(tip.topic)}</span>}
          </div>
          <Heading className="text-copy leading-snug font-semibold text-ink">{tip.title}</Heading>
          {tip.body && <p className="text-sm leading-relaxed text-ink-2">{tip.body}</p>}
          <div className="text-xs text-ink-3">
            <Source tip={tip} />
          </div>
        </li>
      ))}
    </ul>
  );
}

export function FixCards({ tips }: { tips: PrepTip[] }) {
  return (
    <div className="grid gap-2.5">
      {tips.map((tip) => (
        <Disclosure key={tip.id} variant="card" title={<span className="text-copy font-semibold text-ink">{tip.title}</span>} count={tip.steps.length}>
          <ol className="grid list-decimal gap-2 pl-5 text-sm leading-snug text-ink marker:text-ink-3">
            {tip.steps.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
        </Disclosure>
      ))}
    </div>
  );
}

export function PhraseCards({ tips }: { tips: PrepTip[] }) {
  return (
    <ul className="grid gap-2.5 sm:grid-cols-2">
      {tips.map((tip) => (
        <li key={tip.id} className="card flex items-center gap-3 px-4 py-3">
          <div className="min-w-0 flex-1">
            <div className="text-2xl leading-tight text-ink">
              {tip.phrase}
            </div>
            <div className="mt-0.5 text-sm text-ink-3">{tip.title}</div>
          </div>
          <CopyButton text={tip.phrase ?? ""} />
        </li>
      ))}
    </ul>
  );
}

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="btn btn-ghost btn-sm shrink-0"
      onClick={() => {
        navigator.clipboard
          ?.writeText(text)
          .then(() => {
            setDone(true);
            setTimeout(() => setDone(false), 1500);
          })
          .catch(() => {});
      }}
    >
      <Copy size={14} aria-hidden /> {done ? t.prepare.copied : t.prepare.copy}
    </button>
  );
}
