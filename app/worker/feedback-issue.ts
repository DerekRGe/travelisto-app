/**
 * The GitHub issue a feedback report becomes (roadmap U.7), and the one a routine run's report about the engine becomes (`routineIssueFor`).
 * Pure: the report in, the title, body and labels out. Delivery is worker/github-issues.ts.
 *
 * The shape is always the same, so a report read in GitHub reads like every other and `.github/ISSUE_TEMPLATE/` (forms with the
 * same sections) lets an issue filed by hand match:
 *
 *   title    the first line of what the person wrote
 *   labels   from-app, bug | enhancement, area:<portal|trip|admin|sign-in|email>
 *   body     "What happened" (or "Idea"), "Expected" (a problem that says), "Where" (the context as a table), "Reporter" (account id and role),
 *            and last a hidden marker with the report's id (`markerFor`) that lets delivery find the issue again
 *
 * What a person typed goes into Markdown, so it is made safe first (`quote`): HTML and entities are escaped, `@name` and `#123` can no
 * longer mention or link, and every line sits inside one blockquote, so a typed heading, rule, table or code fence cannot open a section of its own.
 * Nothing about the person but their account id and role goes in: no name, no email (the repository is private, but issues are read outside the app).
 */
import { FEEDBACK_AREAS, type FeedbackArea, type FeedbackContext, type FeedbackKind } from "../src/shared/feedback";
import type { RoutineReportKind } from "../src/shared/routine-report";

export interface FeedbackReport {
  /** The report's own id (the form's: letters, digits, "_" and "-"). It goes into the body as the marker that finds the issue again. */
  id: string;
  accountId: string;
  kind: FeedbackKind;
  text: string;
  expected?: string | null;
  context: FeedbackContext;
}

export interface Issue {
  title: string;
  body: string;
  labels: string[];
}

/** The labels the app puts on an issue (scripts/feedback-labels.ts creates them once). `area:` labels beyond the app's three are for issues filed by hand. */
const ISSUE_AREAS = [...FEEDBACK_AREAS, "sign-in", "email"] as const;
export const ISSUE_LABELS: readonly { name: string; color: string; description: string }[] = [
  { name: "from-app", color: "5319e7", description: "Sent with Send feedback in the app" },
  { name: "from-routine", color: "0e8a16", description: "Filed by a routine run: something wrong with the engine that every trip would hit" },
  { name: "bug", color: "d73a4a", description: "Something is wrong" },
  { name: "enhancement", color: "a2eeef", description: "An idea for the app" },
  ...ISSUE_AREAS.map((a) => ({ name: `area:${a}`, color: "bfd4f2", description: `About ${a === "sign-in" ? "signing in" : a === "email" ? "an email the app sent" : `the ${a}`}` })),
];

/** A zero-width space: breaks `@name` and `#12` so GitHub does not turn them into a mention or a link, and reads the same. */
const ZWSP = "\u200b";

/** Control characters out (a newline stays), and Windows line ends made plain. */
const clean = (s: string) => s.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, "");

/** Text safe to put on one line of Markdown, in a title or a table cell. */
function inline(s: string): string {
  return clean(s)
    .replace(/\s+/g, " ")
    .trim()
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\|/g, "\\|")
    .replace(/`/g, "&#96;")
    .replace(/@/g, `@${ZWSP}`)
    .replace(/#(?=\d)/g, `#${ZWSP}`);
}

/** What a person typed, as a blockquote that cannot mention anyone, link an issue, carry HTML or open a section of its own. */
function quote(s: string): string {
  const lines = clean(s)
    .trim()
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/@/g, `@${ZWSP}`)
    .replace(/#(?=\d)/g, `#${ZWSP}`)
    .split("\n");
  // Every line, blank ones too, starts with ">", so the quote never ends and nothing typed is at the top level.
  return lines.map((l) => (l ? `> ${l}` : ">")).join("\n");
}

/** The first line of the report, as a title: trimmed to 80 characters at a space where it can be. */
function titleOf(text: string): string {
  const first = inline(clean(text).split("\n").find((l) => l.trim()) ?? "");
  if (!first) return "Feedback";
  if (first.length <= 80) return first;
  const cut = first.slice(0, 80);
  const space = cut.lastIndexOf(" ");
  return `${(space > 40 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

const labelsFor = (kind: FeedbackKind, area: FeedbackArea): string[] => ["from-app", kind === "problem" ? "bug" : "enhancement", `area:${area}`];

/** The context as a Markdown table: what the person was shown before sending. */
function whereTable(c: FeedbackContext): string {
  const rows: [string, string][] = [
    ["Area", c.area],
    ...(c.route ? ([["Route", `\`${c.route}\``]] as [string, string][]) : []),
    ...(c.page ? ([["Page", inline(c.page)]] as [string, string][]) : []),
    ...(c.item ? ([["Item", `\`${c.item}\``]] as [string, string][]) : []),
    ["Version", `\`${c.version}\``],
    ["Language", c.lang],
    ["Role", c.role],
    ["Device", c.device],
    ["Browser", inline(c.browser)],
    ["Screen width", `${c.width} px`],
    ["Connection", c.online ? "online" : "offline"],
    ["Time", c.at],
  ];
  return ["| | |", "|---|---|", ...rows.map(([k, v]) => `| ${k} | ${v} |`)].join("\n");
}

/** Where a report came from: the app's Send feedback, or a routine run (`npm run agent -- report`). */
export type IssueSource = "feedback" | "routine";

/**
 * The line that ties an issue to its report (roadmap Q.7): an HTML comment, so it does not show, holding only the report's source and
 * id, opaque strings that are no person's data. Delivery that did not learn the issue's number looks the issue up by this line
 * (worker/github-issues.ts). Nothing a person or a run types can produce it: `quote` and `inline` escape every "<".
 */
export const markerFor = (id: string, source: IssueSource = "feedback"): string => `<!-- trip-engine-${source}:${id.replace(/[^A-Za-z0-9_-]/g, "")} -->`;

/** Where an issue is filed and where the engine itself lives, for the "Report this upstream" link (roadmap O.21). */
export interface UpstreamLink {
  /** The repository this deployment files its issues in, `owner/name`. */
  issuesRepo: string;
  /** The engine's upstream repository, `owner/name`; null when the link is switched off. */
  upstream: string | null;
  /** The release this deployment runs (`RELEASE_VERSION`), the version the link carries. The report's own `version` is a build id. */
  version: string;
}

/**
 * What a route PATTERN looks like: fixed lowercase words (no digits) and `:param` placeholders, at most four segments, an optional last `*`.
 * The report's route is a closed value the form checks only for its characters, so a concrete address with an id in it (`/documents/d4f9`)
 * would pass; it does not pass this, and the link then omits the page instead of carrying it.
 */
const ROUTE_PATTERN = /^\/$|^\/\*$|^(\/([a-z]{1,24}(-[a-z]{1,24})*|:[A-Za-z]{1,24})){1,4}(\/\*)?$/;

/**
 * A prefilled "engine bug" form on the upstream repository, or null when this deployment files its issues there already (or the
 * link is off). It carries the release version and, when it has the shape of a route pattern, the page's route, both closed values the report already holds, and never
 * what the person typed, their name or an id.
 */
export function upstreamUrl(link: UpstreamLink, route?: string): string | null {
  const { issuesRepo, upstream, version } = link;
  if (!upstream || upstream.toLowerCase() === issuesRepo.toLowerCase()) return null;
  const q = new URLSearchParams({ template: "engine-bug.yml", version });
  if (route && ROUTE_PATTERN.test(route)) q.set("page", route);
  return `https://github.com/${upstream}/issues/new?${q.toString()}`;
}

export function issueFor(r: FeedbackReport, upstream?: UpstreamLink): Issue {
  const parts = [`### ${r.kind === "problem" ? "What happened" : "Idea"}`, quote(r.text)];
  if (r.kind === "problem" && r.expected?.trim()) parts.push("### Expected", quote(r.expected));
  parts.push("### Where", whereTable(r.context), "### Reporter", `Account \`${r.accountId.replace(/[^A-Za-z0-9_-]/g, "")}\` · role ${r.context.role}`);
  const url = upstream ? upstreamUrl(upstream, r.context.route) : null;
  if (url) parts.push(`[Report this upstream](${url}) (carries only the version and the page, none of the words above)`);
  parts.push(markerFor(r.id));
  return { title: titleOf(r.text), body: `${parts.join("\n\n")}\n`, labels: labelsFor(r.kind, r.context.area) };
}

export interface RoutineReport {
  /** The report's own id (the Worker's), for the marker. */
  id: string;
  runId: string;
  /** The run's trip, by its opaque id: never its name, its address, a person or a place. */
  tripId: string;
  kind: RoutineReportKind;
  title: string;
  body: string;
}

/** An id as code: only the characters an id has, so nothing else can ride along. */
const idCode = (s: string) => `\`${s.replace(/[^A-Za-z0-9_-]/g, "")}\``;

/**
 * A routine run's report about the engine:
 *
 *   title    `Routine: <the run's title>`
 *   labels   from-routine, bug | enhancement
 *   body     "What happened / proposed change" (the run's text, quoted), "Run" (the run's id alone: the run's row names its trip, and an imported trip's id can be readable), the hidden marker
 *
 * The run's text can be swayed by what travelers submitted (an idea, an email, a web page the run read), so it gets the same treatment
 * as a person's feedback: a blockquote that cannot mention anyone, link an issue, carry HTML or open a section of its own.
 */
export function routineIssueFor(r: RoutineReport): Issue {
  const parts = ["### What happened / proposed change", quote(r.body), "### Run", `Run ${idCode(r.runId)}`, markerFor(r.id, "routine")];
  // Escaping can lengthen a 120-character title past GitHub's 256: cut it, never inside an entity.
  const t = inline(r.title) || "report";
  const title = t.length <= 200 ? t : `${t.slice(0, 200).replace(/&[A-Za-z0-9#]*$/, "").trimEnd()}…`;
  return { title: `Routine: ${title}`, body: `${parts.join("\n\n")}\n`, labels: ["from-routine", r.kind === "problem" ? "bug" : "enhancement"] };
}
