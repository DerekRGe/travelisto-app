/** Who a triage question about an idea is for (roadmap 5.20, decisions 2026-12-14): the traveler who added the idea, or the whole group. */
export const QUESTION_FOR = ["sharer", "group"] as const;
export type QuestionFor = (typeof QUESTION_FOR)[number];

/** A question with no recorded audience (asked before the column existed) is for the group, as it always was. */
export const questionAudience = (item: { question_for?: QuestionFor | null }): QuestionFor => (item.question_for === "sharer" ? "sharer" : "group");

/** Whether this person sees the question: a group question, everyone; a `sharer` one, only whoever added the idea. */
export const seesQuestion = (item: { question_for?: QuestionFor | null; created_by_id?: string }, myId: string | null | undefined): boolean =>
  questionAudience(item) === "group" || (!!myId && item.created_by_id === myId);
