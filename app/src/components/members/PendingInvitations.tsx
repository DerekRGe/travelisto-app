import { useSwitch } from "@/lib/switches";
import { useState } from "react";
import { RoleBadge } from "@/components/members/MemberList";
import { SectionTitle } from "@/components/PageHeader";
import { t } from "@/i18n";
import { useConfirmFocus } from "@/lib/confirm-focus";
import { fmtDate } from "@/lib/dates";
import { canResend, canWithdraw, MembersError, type Invitation, type Issued, type MemberRole, type useMembers } from "@/lib/members";
import { toast } from "@/lib/toast";

/**
 * Invitations sent and not yet answered, with Send again (a fresh link; the old one stops working) and Withdraw. What is offered
 * mirrors the Worker: an owner may do both for any invitation, a traveler may resend a follower's and withdraw their own.
 */
export function PendingInvitations({ invitations, myRole, myName, myId, api, onIssued }: { invitations: Invitation[]; myRole: MemberRole; myName: string | undefined; myId?: string | null; api: ReturnType<typeof useMembers>; onIssued: (i: Issued) => void }) {
  const m = t.members;
  const pending = invitations.filter((i) => i.status === "pending");
  const clear = useSwitch("clear-pages");
  if (clear && !pending.length) return null;
  return (
    <section aria-label={m.pendingTitle}>
      <SectionTitle aside={pending.length ? m.count(pending.length) : undefined}>{m.pendingTitle}</SectionTitle>
      {pending.length ? (
        <ul className="grid gap-2">
          {pending.map((i) => (
            <Row key={i.id} invitation={i} myRole={myRole} myName={myName} myId={myId} api={api} onIssued={onIssued} />
          ))}
        </ul>
      ) : (
        <p className="text-sm text-ink-3">{m.pendingNone}</p>
      )}
    </section>
  );
}

function Row({ invitation: i, myRole, myName, myId, api, onIssued }: { invitation: Invitation; myRole: MemberRole; myName: string | undefined; myId?: string | null; api: ReturnType<typeof useMembers>; onIssued: (i: Issued) => void }) {
  const m = t.members;
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { triggerRef, keepRef, land } = useConfirmFocus(confirming);
  const resend = canResend(myRole, i);
  const withdraw = canWithdraw(myRole, i, { id: myId, name: myName });

  const resendNow = async () => {
    setBusy(true);
    setError(null);
    try {
      const issued = await api.resend(i);
      toast.success(m.resent(i.display_name));
      onIssued(issued);
    } catch (e) {
      if (e instanceof MembersError && e.issued) onIssued({ ...e.issued, emailed: false });
      else setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const withdrawNow = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.withdraw(i.id);
      toast.success(m.withdrawn(i.display_name));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };

  return (
    <li className="card grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 p-4">
      <span className="min-w-0">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-semibold">{i.display_name}</span>
          <RoleBadge role={i.role} />
        </span>
        <span className="block text-sm [overflow-wrap:anywhere] text-ink-2">{i.email}</span>
        <span className="block text-sm text-ink-3">
          {i.invited_by ? `${m.pendingBy(i.invited_by)} · ` : ""}
          {m.pendingExpires(fmtDate(i.expires_at.slice(0, 10), true))}
        </span>
      </span>
      {!confirming && (resend || withdraw) && (
        <span className="col-span-2 flex items-center justify-end gap-1">
          {resend && (
            <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={resendNow} aria-label={m.resendFor(i.display_name)}>
              {m.resend}
            </button>
          )}
          {withdraw && (
            <button ref={triggerRef} type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => setConfirming(true)} aria-label={m.withdrawFor(i.display_name)}>
              {m.withdraw}
            </button>
          )}
        </span>
      )}
      {confirming && (
        <span className="col-span-2 flex flex-wrap items-center justify-end gap-2">
          <span className="min-w-0 flex-[1_1_12rem] text-sm text-ink-2">{m.withdrawQuestion(i.display_name)}</span>
          <button ref={keepRef} type="button" className="btn btn-secondary btn-sm" onClick={() => setConfirming(false)} disabled={busy}>
            {m.cancel}
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={busy}
            onClick={() => {
              land();
              void withdrawNow();
            }}
          >
            {m.withdraw}
          </button>
        </span>
      )}
      {error && (
        <p role="alert" className="col-span-2 text-sm problem">
          {error}
        </p>
      )}
    </li>
  );
}
