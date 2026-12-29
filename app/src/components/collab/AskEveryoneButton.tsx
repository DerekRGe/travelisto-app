import { Users } from "lucide-react";
import { t } from "@/i18n";
import { usePeople } from "@/lib/people";
import type { BacklogItem } from "@/shared/api";
import { questionAudience } from "@/shared/idea-questions";

/**
 * "Ask everyone" (roadmap 5.20): sends a question that is for whoever added the idea on to the whole group. Shown to that person only,
 * and only while the question is still theirs. The write goes through the queue, so it works offline and tells the others once; it names the question as it was seen, so a question that has changed since is not sent on. The queue shows any error, so the rejection is only caught here.
 */
export function AskEveryoneButton({ item, className = "" }: { item: BacklogItem; className?: string }) {
  const people = usePeople();
  if (item.status !== "question" || questionAudience(item) !== "sharer" || people.readOnly || !people.isMe(item.created_by_id, item.created_by)) return null;
  return (
    <button type="button" className={`btn btn-secondary btn-sm min-h-11 ${className}`} onClick={() => people.updateBacklog(item.id, { question_for: "group", question_at: item.updated_at }).catch(() => {})}>
      <Users size={16} aria-hidden /> {t.home.askEveryone}
    </button>
  );
}
