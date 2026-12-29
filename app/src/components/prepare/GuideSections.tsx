/**
 * A guide's markdown, folded: every h2 section becomes one row that opens on tap, so a long guide
 * reads as a short list of headings. A link to a heading (/prepare/money#cash) opens its section.
 *
 *   <GuideSections html={page.html} />
 */
import { useEffect, useMemo, useState } from "react";
import { useLocation } from "react-router";
import { DocContent } from "@/components/DocContent";
import { Disclosure } from "@/components/Disclosure";
import { scrollBehavior } from "@/lib/motion";
import type { PrepTopic } from "@/shared/schema";
import { hashId } from "@/shared/safe-decode";

interface Section {
  id: string;
  title: string;
  html: string;
  /** ids of the headings inside (for deep links) */
  ids: string[];
}

/** Split rendered HTML at its h2 headings. Anything before the first h2 is the intro. */
export function splitSections(html: string): { intro: string; sections: Section[] } {
  const doc = new DOMParser().parseFromString(html, "text/html");
  let intro = "";
  const sections: Section[] = [];
  for (const el of Array.from(doc.body.childNodes)) {
    if (el instanceof HTMLElement && el.tagName === "H2") {
      sections.push({ id: el.id, title: el.textContent?.trim() ?? "", html: "", ids: [el.id] });
      continue;
    }
    const out = el instanceof HTMLElement ? el.outerHTML : (el.textContent ?? "");
    const cur = sections.at(-1);
    if (cur) {
      cur.html += out;
      if (el instanceof HTMLElement) {
        if (el.id) cur.ids.push(el.id);
        el.querySelectorAll("[id]").forEach((x) => cur.ids.push(x.id));
      }
    } else intro += out;
  }
  return { intro: intro.trim(), sections };
}

export function GuideSections({ html, topic, openAll }: { html: string; topic?: PrepTopic; /** Every section starts open (the packing list). */ openAll?: boolean }) {
  const { hash } = useLocation();
  const { intro, sections } = useMemo(() => splitSections(html), [html]);
  const target = hash ? hashId(hash) : undefined;
  const [openId, setOpenId] = useState<string | undefined>(() => sections.find((s) => target && s.ids.includes(target))?.id);
  useEffect(() => {
    const s = sections.find((x) => target && x.ids.includes(target));
    if (!s) return;
    setOpenId(s.id);
    requestAnimationFrame(() => document.getElementById(target!)?.scrollIntoView({ behavior: scrollBehavior() }));
  }, [target, sections]);
  return (
    <div className="grid gap-2">
      {intro && <DocContent html={intro} className="mb-2" topic={topic} />}
      <div className="card divide-y divide-line overflow-hidden px-4">
        {sections.map((s) => (
          <Disclosure key={`${s.id}:${openId === s.id}`} id={`sec-${s.id}`} title={<span className="text-copy text-ink">{s.title}</span>} defaultOpen={openAll || openId === s.id}>
            <div id={s.id} className="pb-4">
              <DocContent html={s.html} topic={topic} />
            </div>
          </Disclosure>
        ))}
      </div>
    </div>
  );
}
