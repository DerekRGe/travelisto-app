import { Link, useLocation } from "react-router";
import { useGroupRules } from "@/lib/group-rules";
import { t } from "@/i18n";
import type { Changeset } from "@/shared/schema";
import { Disclosure } from "@/components/Disclosure";
import { EmptyState } from "@/components/EmptyState";
import { FeatureScaffold } from "@/components/FeatureScaffold";
import { LoadError } from "@/components/LoadError";
import { NotifyPrompt } from "@/components/NotifyPrompt";
import { SectionTitle } from "@/components/PageHeader";
import { SkeletonList } from "@/components/Skeleton";
import { ApprovalCard, proposalOutcome } from "@/components/collab/ApprovalCard";
import { OwnerReviewCard } from "@/components/collab/OwnerReviewCard";
import { ReachesPlan } from "@/components/collab/ReachesPlan";
import { ASSISTANT_DISPLAY_NAME, noAssistant } from "@/lib/assistant";
import { useContent } from "@/lib/content";
import { useNow } from "@/lib/clock";
import { fmtDate } from "@/lib/dates";
import { usePeople } from "@/lib/people";
import { changesetState } from "@/lib/trip";
import { hashId as readHashId } from "@/shared/safe-decode";

export default function ApprovalsPage() {
  const people = usePeople();
  const { data, status, reload } = useContent();
  const { hash } = useLocation();
  const tx = t.collab.approvalsPage;
  const target = readHashId(hash);
  const now = useNow(60_000);

  const cardList = (items: { cs: Changeset }[]) => (
    <ul className="grid gap-4">
      {items.map(({ cs }) => (
        <li key={cs.id} className="min-w-0">
          <ProposalCard cs={cs} />
        </li>
      ))}
    </ul>
  );

  const sets = [...(data?.changesets ?? [])].sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));
  const withState = sets.map((cs) => ({ cs, st: changesetState(cs, people, now) }));
  // Closed by the rules (passed, decided or expired) or already in the plan.
  const decided = withState.filter(({ st }) => st.rule.closed);
  const open = withState.filter(({ st }) => !st.rule.closed);
  // The owner's review queue (roadmap 5.8): big changes only a trip owner decides, in a section of their own.
  const ownerQueue = open.filter(({ st }) => st.rule.ownerDecides);
  const needsMe = open.filter(({ st }) => st.awaitingMe && !st.rule.ownerDecides);
  const others = open.filter(({ st }) => !st.awaitingMe && !st.rule.ownerDecides);
  const isOwner = !!people.me?.admin;
  const ownerSection = ownerQueue.length > 0 && (
    <>
      <SectionTitle aside={`${ownerQueue.length}`}>{isOwner ? t.collab.ownerReview.sectionMine : t.collab.ownerReview.section}</SectionTitle>
      {cardList(ownerQueue)}
    </>
  );

  const mine = needsMe.length + (isOwner ? ownerQueue.length : 0);
  const news = !data ? undefined : mine ? tx.needYourVote(mine) : open.length ? tx.caughtUp : undefined;
  // An older proposal (before the group's current rule) is judged by the old rule, which "How it works" says only while one is on the page.
  const byHand = noAssistant(people.state?.triage);
  const hasOlder = withState.some(({ st }) => st.rule.legacy);

  return (
    <FeatureScaffold group="approvals" lede={news} about={tx.lede}>
      <NotifyPrompt className="mb-6" />
      <ReachesPlan className="mb-6 max-w-prose text-sm text-ink-3" />
      {!data && status === "error" ? (
        <LoadError onRetry={reload} />
      ) : !data ? (
        <SkeletonList rows={2} rowClassName="h-48" />
      ) : sets.length === 0 ? (
        <>
          <EmptyState
            title={tx.noProposals}
            body={byHand ? (isOwner ? t.byHand.approvals.noneOwner : t.byHand.approvals.none) : isOwner ? tx.noProposalsBodyOwner(ASSISTANT_DISPLAY_NAME) : tx.noProposalsBody(ASSISTANT_DISPLAY_NAME)}
            action={
              <Link to="/backlog" className="btn btn-primary">
                {t.collab.composer.title}
              </Link>
            }
          />
          <HowItWorks className="mt-6" byHand={byHand} />
        </>
      ) : (
        <>
          {isOwner && ownerSection}

          {needsMe.length > 0 && (
            <>
              <SectionTitle aside={`${needsMe.length}`}>{tx.needsYourVote}</SectionTitle>
              {cardList(needsMe)}
            </>
          )}

          {others.length > 0 && (
            <>
              <SectionTitle aside={`${others.length}`}>{people.me ? tx.waitingOthers : tx.openProposals}</SectionTitle>
              {cardList(others)}
            </>
          )}

          {!isOwner && ownerSection}

          {open.length === 0 && (
            <EmptyState compact title={tx.nothingToVote} body={tx.allDecided} />
          )}

          {decided.length > 0 && (
            <Disclosure
              title={tx.decided}
              count={decided.length}
              className="mt-8"
              defaultOpen={decided.some(({ cs }) => cs.id === target)}
            >
              <ul className="divide-y divide-line border-y border-line">
                {decided.map(({ cs, st }) => {
                  const outcome = proposalOutcome(cs, st, people.travelers.length);
                  return (
                    <li key={cs.id}>
                      <Disclosure
                        className="[&>div]:pb-3"
                        defaultOpen={cs.id === target}
                        title={
                          <span className="flex min-w-0 items-center gap-2">
                            <span className="line-clamp-2 min-w-0 flex-1 text-ink [overflow-wrap:anywhere]" title={cs.title}>{cs.title}</span>
                            {outcome && (
                              <span className="shrink-0 text-xs font-semibold" style={{ color: outcome.tone }}>
                                {outcome.label}
                                {(cs.accepted_on ?? st.rule.closedAt) && <span className="font-normal text-ink-3"> · {fmtDate((cs.accepted_on ?? st.rule.closedAt)!.slice(0, 10))}</span>}
                              </span>
                            )}
                          </span>
                        }
                      >
                        <ProposalCard cs={cs} />
                      </Disclosure>
                    </li>
                  );
                })}
              </ul>
            </Disclosure>
          )}

          <Disclosure title={tx.howItWorks} className="mt-2">
            <HowItWorks bare older={hasOlder} byHand={byHand} />
          </Disclosure>
        </>
      )}
    </FeatureScaffold>
  );
}

/** The owner's decision gets the owner's review card; every other proposal the group's card. */
const ProposalCard = ({ cs }: { cs: Changeset }) => (cs.decider === "owner" && !cs.options ? <OwnerReviewCard cs={cs} /> : <ApprovalCard cs={cs} />);

function HowItWorks({ bare, className, older, byHand }: { bare?: boolean; className?: string; older?: boolean; byHand: boolean }) {
  const { proposal_rule: passRule } = useGroupRules();
  const p = t.collab.approvalsPage;
  const steps = byHand ? t.byHand.approvals.steps : p.steps(ASSISTANT_DISPLAY_NAME);
  // One sentence per rule of the group, as a list under the step that says who answers.
  const rules = [...p.rules[passRule], ...(older ? [p.olderRule] : [])];
  return (
    <div className={className}>
      {!bare && <SectionTitle>{t.collab.approvalsPage.howItWorks}</SectionTitle>}
      <ol className="grid gap-2.5 sm:grid-cols-2">
        {steps.map((s, i) => (
          <li key={s.title} className="card flex gap-3 p-3.5">
            <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-accent-soft font-display text-base text-accent" aria-hidden>
              {i + 1}
            </span>
            <div className="min-w-0">
              <div className="text-sm font-semibold text-ink">{s.title}</div>
              <p className="mt-0.5 text-sm leading-snug text-ink-3">{s.body}</p>
              {i === 2 && (
                <ul className="mt-1.5 grid list-disc gap-1 pl-4 text-sm leading-snug text-ink-3">
                  {rules.map((r) => (
                    <li key={r}>{r}</li>
                  ))}
                </ul>
              )}
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}
