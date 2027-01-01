import { flushSync } from "react-dom";
import { useSwitch } from "@/lib/switches";
import { UserPlus } from "lucide-react";
import { useState } from "react";
import { AccessNote, eventVerb, MemberRow } from "@/components/family/FollowerRows";
import { InviteCard } from "@/components/family/InviteCard";
import { Disclosure } from "@/components/Disclosure";
import { EmptyState } from "@/components/EmptyState";
import { InviteForm } from "@/components/members/InviteForm";
import { LinkCard } from "@/components/members/LinkCard";
import { MemberList } from "@/components/members/MemberList";
import { PendingInvitations } from "@/components/members/PendingInvitations";
import { PageHeader, SectionTitle } from "@/components/PageHeader";
import { Skeleton } from "@/components/Skeleton";
import { t } from "@/i18n";
import { timeAgo } from "@/lib/dates";
import { useFamily } from "@/lib/family";
import { useMembers, type Issued, type MemberRole } from "@/lib/members";
import { usePeople } from "@/lib/people";
import type { FamilyInvite } from "@/shared/api";
import { tripSettings } from "@/shared/trip-settings";

/**
 * People: who is on the trip (Owners, Travelers, Followers), who has been invited, and the way to invite more. It grew out of the
 * Family page: followers are still added here, and a second traveler still approves them while the trip's `followerApproval` is on
 * (it is skipped when it is "none", and for an owner's own additions). Followers cannot open this page; the Worker refuses them
 * its data as well. Owners invite any role, change roles and remove people; travelers invite followers.
 */
export default function PeoplePage() {
  const people = usePeople();
  const fam = useFamily();
  const api = useMembers();
  const me = people.me?.name;
  const meId = people.myId;
  const myRole: MemberRole = people.me?.admin ? "owner" : "traveler";
  const m = t.members;
  // What was just made in this visit: a follower's message to send (the follower list's own card), or a direct invitation's link.
  const [follower, setFollower] = useState<{ name: string; invite: FamilyInvite; pending: boolean } | null>(null);
  const clear = useSwitch("clear-pages");
  const [inviting, setInviting] = useState(false);
  const [issued, setIssued] = useState<Issued | null>(null);
  const approvalOn = tripSettings().followerApproval !== "none";
  const waiting = fam.state?.members.filter((x) => x.status === "pending") ?? [];

  return (
    <>
      <PageHeader word="people" title={t.shell.nav.people.label} about={myRole === "owner" ? m.lede : m.ledeTraveler}
        actions={
          clear && api.enabled && api.members && api.invitations && !inviting && (
            <button type="button" className="btn btn-primary" onClick={() => {
              // The button goes and the form takes its place: start in its first box.
              flushSync(() => setInviting(true));
              document.querySelector<HTMLElement>("main form input")?.focus();
            }}>
              <UserPlus size={16} aria-hidden /> {m.inviteTitle}
            </button>
          )
        }
      />
      {!api.enabled ? (
        <EmptyState title={m.needsConnection} body={m.needsConnectionBody} />
      ) : !api.members || !api.invitations ? (
        api.error ? (
          <EmptyState
            title={m.loadFailed}
            body={api.error}
            action={
              <button type="button" className="btn btn-secondary" onClick={() => api.reload()}>
                {t.common.retry}
              </button>
            }
          />
        ) : (
          <Skeleton className="h-64" />
        )
      ) : (
        <div className="space-y-8">
          {fam.state && <AccessNote connected={fam.state.access.connected} error={fam.state.access.error} />}
          {/* The page is who is on the trip; the form opens when someone asks for it. */}
          {(!clear || inviting) && (
          <InviteForm
            myRole={myRole}
            fam={fam}
            invite={api.invite}
            onFollower={(name, invite, pending) => {
              setIssued(null);
              setFollower({ name, invite, pending });
            }}
            onIssued={(i) => {
              setFollower(null);
              setIssued(i);
            }}
          />
          )}
          {issued && <LinkCard issued={issued} onDone={() => setIssued(null)} />}
          {follower && <InviteCard name={follower.name} invite={follower.invite} pending={follower.pending} onDone={() => setFollower(null)} />}

          {approvalOn && waiting.length > 0 && fam.state && (
            <section aria-label={m.approvalsTitle}>
              <SectionTitle>{m.approvalsTitle}</SectionTitle>
              <ul className="grid gap-2">
                {waiting.map((x) => (
                  <MemberRow key={x.id} m={x} me={me} meId={meId} admin={!!people.me?.admin} fam={fam} />
                ))}
              </ul>
            </section>
          )}

          <MemberList members={api.members} myRole={myRole} myName={me} myId={meId} api={api} fam={fam} />
          <PendingInvitations invitations={api.invitations} myRole={myRole} myName={me} myId={meId} api={api} onIssued={setIssued} />

          {fam.state && fam.state.events.length > 0 && (
            <Disclosure title={m.history} count={fam.state.events.length}>
              <ul className="grid gap-1.5 text-sm text-ink-2">
                {fam.state.events.map((e) => (
                  <li key={e.id}>
                    <span className="font-medium text-ink">{e.by_user}</span> {eventVerb(e)} <span className="font-medium text-ink">{e.name}</span> <span className="[overflow-wrap:anywhere] text-ink-3">({e.email})</span>
                    {e.detail && <span className="text-ink-3">: {e.detail}</span>} <span className="text-ink-3">· {timeAgo(e.at)}</span>
                  </li>
                ))}
              </ul>
            </Disclosure>
          )}
        </div>
      )}
    </>
  );
}
