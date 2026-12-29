/**
 * A routine report: what a run files when it finds something wrong with the engine or its skills that every trip would hit (a step
 * that is wrong, a command that refuses valid input, a missing rule). `npm run agent -- report <file.md>` sends it; the Worker keeps it
 * and makes it a GitHub issue (worker/agent.ts, worker/github-issues.ts). One schema for both, so the command can say what is wrong
 * before it sends anything.
 *
 * The text is the run's own words, which submitted trip content can influence: it is quoted when it becomes an issue
 * (worker/feedback-issue.ts) and never logged.
 */
import { z } from "zod";

/** A problem (the issue's `bug` label) or an idea (`enhancement`): the same two kinds as the app's feedback. */
export const ROUTINE_REPORT_KINDS = ["problem", "idea"] as const;
export type RoutineReportKind = (typeof ROUTINE_REPORT_KINDS)[number];

export const ROUTINE_REPORT_TITLE_MAX = 120;
export const ROUTINE_REPORT_BODY_MAX = 8000;
/** Reports one run may file: enough for a run that found a few things, too few for one that went wrong to flood the repository. */
export const ROUTINE_REPORTS_PER_RUN = 5;

export const RoutineReportBodySchema = z
  .object({
    kind: z.enum(ROUTINE_REPORT_KINDS),
    title: z.string().trim().min(1).max(ROUTINE_REPORT_TITLE_MAX),
    /** What went wrong and the change proposed: never empty, so an issue always says why it exists. */
    body: z.string().trim().min(1).max(ROUTINE_REPORT_BODY_MAX),
  })
  .strict();

/** What the Worker answers: the report's id, and its issue's number once it has one (null: kept, and the tick delivers it). */
export interface RoutineReportAnswer {
  id: string;
  issue: number | null;
  /** The same run filed a report with this title before: that one is the answer, and nothing new was kept. */
  duplicate?: boolean;
}

/** A report file: its first non-blank line is the title (a leading Markdown "#" taken off), the rest the body. */
export function parseReportFile(text: string): { title: string; body: string } {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const at = lines.findIndex((l) => l.trim());
  if (at < 0) return { title: "", body: "" };
  return { title: lines[at].trim().replace(/^#+\s*/, ""), body: lines.slice(at + 1).join("\n").trim() };
}
