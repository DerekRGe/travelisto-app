/** /prepare/tips: every prep tip, newest first, with topic chips. "New" marks the last week's tips. */
import { useMemo } from "react";
import { useSearchParams } from "react-router";
import { t } from "@/i18n";
import { EmptyState } from "@/components/EmptyState";
import { LoadError } from "@/components/LoadError";
import { PageHeader } from "@/components/PageHeader";
import { Skeleton } from "@/components/Skeleton";
import { FixCards, PhraseCards, TipCards } from "@/components/prepare/Tips";
import { topicLabel } from "@/components/prepare/topics";
import { usePrep } from "@/components/prepare/usePrep";
import { byTip, TOPICS } from "@/lib/prep";
import { Chip } from "@/components/ui/Chip";

export default function PrepTipsPage() {
  const prep = usePrep();
  const [params, setParams] = useSearchParams();
  const topic = TOPICS.find((x) => x.id === params.get("topic"))?.id;
  const tips = useMemo(() => prep.tips.filter((x) => !topic || x.topic === topic).sort(byTip), [prep.tips, topic]);
  const pick = (v?: string) =>
    setParams(
      (p) => {
        if (v) p.set("topic", v);
        else p.delete("topic");
        return p;
      },
      { replace: true },
    );
  return (
    <>
      <PageHeader title={t.prepare.tipsTitle} about={t.prepare.tipsLede} />
      {!prep.loaded && prep.status === "error" ? (
        <LoadError onRetry={prep.reload} />
      ) : !prep.loaded ? (
        <Skeleton className="h-96" />
      ) : (
        <div className="grid gap-5">
          <p role="status" className="sr-only">
            {t.explore.shown(tips.length)}
          </p>
          <div className="scroll-x -mx-1 flex gap-1.5 px-1 py-1" role="group" aria-label={t.prepare.topics}>
            <Chip pressed={!topic} onClick={() => pick()}>
              {t.prepare.allTopics}
            </Chip>
            {TOPICS.filter((x) => prep.tips.some((y) => y.topic === x.id)).map((x) => (
              <Chip key={x.id} pressed={topic === x.id} onClick={() => pick(topic === x.id ? undefined : x.id)}>
                {topicLabel(x.id)}
              </Chip>
            ))}
          </div>
          {tips.length === 0 ? (
            <EmptyState compact title={t.prepare.noTips} />
          ) : (
            <>
              <TipCards tips={tips.filter((x) => x.kind !== "fix" && x.kind !== "phrase")} today={prep.today} showTopic={!topic} heading="h2" />
              <FixCards tips={tips.filter((x) => x.kind === "fix")} />
              <PhraseCards tips={tips.filter((x) => x.kind === "phrase")} />
            </>
          )}
        </div>
      )}
    </>
  );
}
