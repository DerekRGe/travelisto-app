/**
 * Who wrote a pull request, so its tests are reviewed by another model family (roadmap V.11): the families ticked under
 * "AI used" in its body, the families named by its commits' `Co-Authored-By:` trailers, and what to exclude.
 * Pure, Node's own modules only (none needed). The body and the messages are untrusted: they are scanned a line at a time,
 * no expression can backtrack badly, and only the fixed names below ever come out.
 *
 * - A tick counts only under the "AI used" heading, outside HTML comments and fenced code.
 * - Excluded: every family ticked or found. A trailer is a hint that can only add to the ticks, never remove one.
 * - "Other" is a family with no box of its own: every family in models.json without a box is excluded, since it may be it.
 * - "Unknown" excludes nothing by itself; what else is ticked or found still is.
 * - Copilot, Cursor and the like host several families: in a trailer they count as "unknown", never as a guess.
 * - "None" beside a family or an AI tool is a contradiction: the families are excluded anyway, and the comment says so.
 * - Any other co-author is a person.
 */
export const FAMILIES = ["anthropic", "openai", "google", "xai"] as const;
export type Family = (typeof FAMILIES)[number];
export type Declared = Family | "other" | "none" | "unknown";
export type Found = Family | "unknown";
export type Authorship = { declared: Declared[]; found: Found[] };
export type AuthorInput = { body: string; commits: string[] };

const NAMES: Record<Declared, string> = { anthropic: "Anthropic", openai: "OpenAI", google: "Google", xai: "xAI", other: "other", none: "none", unknown: "unknown" };
const DECLARED = Object.keys(NAMES) as Declared[];
export const familyName = (family: string): string => (Object.hasOwn(NAMES, family) ? NAMES[family as Declared] : "another family");

/** Where each run of backticks that opens a code span ends, by where it starts. */
function codeSpans(line: string): Map<number, number> {
  const runs = [...line.matchAll(/`+/g)].map((m) => ({ at: m.index, size: m[0].length }));
  const next = new Map<number, number>();
  const ends = new Map<number, number>();
  for (let i = runs.length - 1; i >= 0; i--) {
    const { at, size } = runs[i];
    const close = next.get(size);
    if (close !== undefined) ends.set(at, close + size);
    next.set(size, at);
  }
  return ends;
}

/** The body's lines as GitHub shows them: without HTML comments and fenced code. */
function shownLines(body: string): string[] {
  const shown: string[] = [];
  let fence = "";
  let inComment = false;
  for (const line of body.split("\n")) {
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (mark && mark[0] === fence[0] && mark.length >= fence.length && line.trim() === mark) fence = "";
      continue;
    }
    if (mark && !inComment) {
      fence = mark;
      continue;
    }
    const spans = codeSpans(line);
    const marks = /<!--|`+/g;
    let kept = "";
    let at = 0;
    while (at < line.length) {
      if (inComment) {
        const end = line.indexOf("-->", at);
        if (end < 0) break;
        at = end + 3;
        inComment = false;
        continue;
      }
      marks.lastIndex = at;
      const found = marks.exec(line);
      if (!found) {
        kept += line.slice(at);
        break;
      }
      if (found[0] === "<!--") {
        kept += line.slice(at, found.index);
        // `<!-->` is a whole comment.
        at = found.index + 2;
        inComment = true;
      } else {
        const end = spans.get(found.index) ?? found.index + found[0].length;
        kept += line.slice(at, end);
        at = end;
      }
    }
    shown.push(kept);
  }
  return shown;
}

export function declaredIn(body: string): Declared[] {
  const ticked = new Set<string>();
  let inSection = false;
  for (const line of shownLines(body)) {
    if (/^ {0,3}#{1,6}\s/.test(line)) inSection = /^ {0,3}#{1,6}\s+ai used\b/i.test(line);
    else if (inSection) {
      const name = /^ {0,3}[-*+] \[[xX]\] +(anthropic|openai|google|xai|other|none|unknown)\b/i.exec(line)?.[1];
      if (name) ticked.add(name.toLowerCase());
    }
  }
  return DECLARED.filter((d) => ticked.has(d));
}

/** Known tools, by the trailer's whole name or whole address. A person who shares a first name has more name than this. */
const TRAILERS: { is: Found; name: RegExp; address: RegExp }[] = [
  { is: "unknown", name: /^(?:github )?copilot(?:\[bot\])?$|^cursor(?: ?agent)?$|^devin(?: ai|-ai-integration\[bot\])?$|^aider\b/, address: /^(?:\d+\+)?copilot@users\.noreply\.github\.com$|^cursoragent@cursor\.com$|^(?:noreply|aider)@aider\.chat$/ },
  { is: "anthropic", name: /^claude(?:\[bot\]| (?:code|sonnet|opus|haiku|fable)\b.*)?$/, address: /^noreply@anthropic\.com$/ },
  { is: "openai", name: /^(?:openai )?codex(?: cli|\[bot\])?$|^chatgpt(?:-codex-connector\[bot\])?$|^gpt-\d/, address: /^(?:noreply|codex)@openai\.com$/ },
  { is: "google", name: /^gemini(?:\[bot\]| cli| code assist| \d.*)?$|^gemini-(?:cli|code-assist)(?:\[bot\])?$|^google-labs-jules\[bot\]$/, address: /^(?:noreply|gemini-cli-agent)@google\.com$/ },
  { is: "xai", name: /^grok(?: code\b.*| \d.*|\[bot\])?$/, address: /^noreply@x\.ai$/ },
];

export function foundIn(commits: string[]): Found[] {
  const found = new Set<Found>();
  for (const message of commits) {
    for (const line of message.split("\n")) {
      const trailer = line.trim();
      if (trailer.slice(0, 15).toLowerCase() !== "co-authored-by:") continue;
      const rest = trailer.slice(15);
      const open = rest.lastIndexOf("<");
      const close = rest.indexOf(">", open + 1);
      const name = (open < 0 ? rest : rest.slice(0, open)).trim().slice(0, 100).toLowerCase().replace(/\s+/g, " ");
      const address = open < 0 || close < 0 ? "" : rest.slice(open + 1, close).trim().slice(0, 200).toLowerCase();
      // A host comes first: "Copilot" with a model vendor's address is still a host.
      const tool = TRAILERS.find((t) => t.name.test(name)) ?? TRAILERS.find((t) => t.address.test(address));
      if (tool) found.add(tool.is);
    }
  }
  return [...FAMILIES, "unknown" as const].filter((f) => found.has(f));
}

export const authorship = ({ body, commits }: AuthorInput): Authorship => ({ declared: declaredIn(body), found: foundIn(commits) });

const isFamily = (name: string): name is Family => (FAMILIES as readonly string[]).includes(name);

/** The families of models.json (`configured`) that may have written some of it. */
export function excludedFamilies({ declared, found }: Authorship, configured: string[]): Set<string> {
  const excluded = new Set<string>([...declared, ...found].filter(isFamily));
  if (declared.includes("other")) for (const family of configured) if (!isFamily(family)) excluded.add(family);
  return excluded;
}

/** What the comment says about the author. */
export function authorLines({ declared, found }: Authorship): string[] {
  const list = (names: Declared[]) => names.map((n) => NAMES[n]).join(", ") || "nothing";
  const lines = [`Author's model: declared ${list(declared)}; found in commit trailers ${list(found)}.`];
  const families = [...declared, ...found].some(isFamily);
  if (declared.includes("none") && (families || declared.includes("other") || found.length))
    lines.push('"None" is ticked, but the pull request also names an AI tool. What was named is excluded.');
  else if (!families && !declared.includes("none")) lines.push("The author's model is unknown.");
  else if (declared.includes("unknown") || found.includes("unknown")) lines.push("Part of it may be by a model that is unknown.");
  return lines;
}

/** `{ "body": string, "commits": string[] }`, or our own message: the parser's would quote the pull request. */
export function parseAuthorInput(text: string): AuthorInput {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }
  const { body, commits } = (parsed ?? {}) as Partial<Record<keyof AuthorInput, unknown>>;
  if (typeof body !== "string" || !Array.isArray(commits) || !commits.every((c) => typeof c === "string")) throw new Error('--author needs {"body": string, "commits": string[]}');
  return { body, commits };
}
