/** Browser-side parsing of decisions/log and decisions/open-questions HTML (no build changes needed). */
export interface Decision {
  date: string;
  html: string; // inner HTML with the leading date stripped
  key: string;
}
export interface Question {
  id: string;
  html: string;
}
export interface QuestionGroup {
  id: string;
  emoji: string;
  title: string;
  questions: Question[];
}

export function parseDecisions(html: string): Decision[] {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const out: Decision[] = [];
  doc.querySelectorAll("body > ul > li").forEach((li, i) => {
    const raw = li.innerHTML.trim();
    const m = li.textContent?.trim().match(/^(\d{4}-\d{2}-\d{2})\s*:?\s*/);
    if (!m) return;
    // Strip the date prefix from the first text node inside the item.
    const walker = document.createTreeWalker(li, NodeFilter.SHOW_TEXT);
    let n = walker.nextNode();
    while (n && !n.nodeValue?.trim()) n = walker.nextNode();
    if (n && n.nodeValue) n.nodeValue = n.nodeValue.replace(/^\s*\d{4}-\d{2}-\d{2}\s*:?\s*/, "");
    out.push({ date: m[1], html: li.innerHTML.trim() || raw, key: `${m[1]}-${i}` });
  });
  return out;
}

export function parseQuestions(html: string): QuestionGroup[] {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const groups: QuestionGroup[] = [];
  let cur: QuestionGroup | null = null;
  for (const el of Array.from(doc.body.children)) {
    if (el.tagName === "H2") {
      const t = el.textContent?.trim() ?? "";
      const m = t.match(/^(\p{Extended_Pictographic}️?)\s*(.*)$/u);
      cur = { id: el.id, emoji: m?.[1] ?? "", title: m?.[2] ?? t, questions: [] };
      groups.push(cur);
    } else if (cur) {
      el.querySelectorAll<HTMLElement>("li[data-task-id]").forEach((li) => {
        const clone = li.cloneNode(true) as HTMLElement;
        clone.querySelector("input")?.remove();
        cur!.questions.push({ id: li.dataset.taskId!, html: clone.innerHTML.trim() });
      });
    }
  }
  return groups;
}
