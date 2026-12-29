import { Check, Pencil, Share2, Trash2, X } from "lucide-react";
import { useEffect, useId, useState, type FormEvent } from "react";
import { t } from "@/i18n";
import { InviteCard } from "@/components/family/InviteCard";
import { Dialog, useDirtyForm } from "@/components/Dialog";
import { useConfirmFocus } from "@/lib/confirm-focus";
import { useFamily } from "@/lib/family";
import { isMe } from "@/lib/identity";
import { toast } from "@/lib/toast";
import type { FamilyEvent, FamilyInvite, FamilyMember } from "@/shared/api";
import { iconOnly } from "@/components/ui/iconOnly";


/**
 * The follower list's rows and notices (roadmap 2.6), shown on the People page (src/pages/PeoplePage.tsx): a traveler adds a follower, a different
 * traveler approves them before they can sign in (unless the trip's `followerApproval` is "none"), and whoever added them can rename, change the
 * email (which needs approving again), show their invite or remove them.
 */
export const eventVerb = (e: FamilyEvent) => t.home.family.events[e.action];

export function AccessNote({ connected, error }: { connected: boolean; error?: string | null }) {
  if (connected && !error) return null;
  return (
    <p role="status" className="rounded-xl bg-highlight-soft px-4 py-3 text-sm text-ink-2">
      {!connected
        ? t.home.family.accessNotConnected
        : t.home.family.accessError}
    </p>
  );
}

/** Which field a sign-up error is about, going by the worker's wording. Others (the cap) belong to the whole form. */
export const errorField = (message: string): "name" | "email" | undefined => (/^name\b/i.test(message) ? "name" : /email/i.test(message) ? "email" : undefined);

export function MemberRow({ m, me, meId, admin, fam }: { m: FamilyMember; me: string | undefined; meId?: string | null; admin: boolean; fam: ReturnType<typeof useFamily> }) {
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState<"remove" | "decline" | false>(false);
  const [editing, setEditing] = useState(false);
  const [inviting, setInviting] = useState(false);
  const { triggerRef, keepRef, land } = useConfirmFocus(!!confirming);
  const mine = isMe({ id: meId, name: me }, m.added_by_id, m.added_by);
  const canApprove = m.status === "pending" && !mine;
  const canRemove = (mine || admin) && !canApprove;
  const f = t.home.family;
  const run = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await fn();
      toast.success(done);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };
  return (
    // A grid, not a wrapping flex row: the icons always sit beside the text, whether a row has two or three of them
    // (three used to drop to a row of their own on a phone). Buttons with words (Approve, the Remove question) take
    // the full width underneath. The text column can shrink, so Safari never gives the buttons the whole row.
    <li className="card grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-3 p-4">
      <span className="min-w-0">
        <span className="block font-semibold">{m.name}</span>
        <span className="block text-sm [overflow-wrap:anywhere] text-ink-2">{m.email}</span>
        <span className="block text-sm text-ink-3">
          {f.addedBy(mine ? f.you : m.added_by)}
          {m.approved_by ? f.approvedBy(isMe({ id: meId, name: me }, m.approved_by_id, m.approved_by) ? f.you : m.approved_by) : mine ? f.waitingForOthers : ""}
        </span>
      </span>
      {confirming ? (
        <span className="col-span-2 flex flex-wrap items-center justify-end gap-2">
          <span className="min-w-0 flex-[1_1_10rem] text-sm text-ink-2">{confirming === "decline" ? f.declineQuestion(m.name) : m.status === "active" ? f.removeActive(m.name) : f.removeQuestion(m.name)}</span>
          <button ref={keepRef} type="button" className="btn btn-secondary btn-sm" onClick={() => setConfirming(false)} disabled={busy}>
            {t.common.cancel}
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => {
              land();
              run(() => fam.remove(m.id), confirming === "decline" ? f.declined(m.name) : f.removed(m.name));
            }}
            disabled={busy}
          >
            {confirming === "decline" ? f.decline : t.common.remove}
          </button>
        </span>
      ) : (
        <span className={canApprove ? "col-span-2 flex flex-wrap items-center justify-end gap-2" : "flex items-center"}>
          {canApprove && (
            <>
              <button ref={triggerRef} type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => setConfirming("decline")}>
                <X size={14} aria-hidden /> {f.decline}
              </button>
              <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => run(() => fam.approve(m.id), f.canSignInNow(m.name))}>
                <Check size={14} aria-hidden /> {f.approve}
              </button>
            </>
          )}
          {(mine || admin) && (
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => setInviting(true)} aria-label={f.invite.showFor(m.name)}>
              <Share2 size={16} aria-hidden /> {f.invite.show}
            </button>
          )}
          {mine && (
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => setEditing(true)} aria-label={f.editTitle(m.name)}>
              <Pencil size={16} aria-hidden /> {t.common.edit}
            </button>
          )}
          {canRemove && (
            <button ref={triggerRef} type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => setConfirming("remove")} aria-label={f.removeName(m.name)} title={t.common.remove} {...iconOnly("remove")}>
              <Trash2 size={16} aria-hidden />
            </button>
          )}
        </span>
      )}
      {(mine || admin) && <InviteDialog open={inviting} onClose={() => setInviting(false)} m={m} fam={fam} />}
      {mine && <EditMember open={editing} onClose={() => setEditing(false)} m={m} fam={fam} />}
    </li>
  );
}

/** The invite for someone already on the list, fetched when opened (it's built from the server's link and their language). */
export function InviteDialog({ open, onClose, m, fam }: { open: boolean; onClose: () => void; m: FamilyMember; fam: ReturnType<typeof useFamily> }) {
  const [invite, setInvite] = useState<FamilyInvite | null>(null);
  const [failed, setFailed] = useState(false);
  const f = t.home.family;
  const { invite: load } = fam;
  useEffect(() => {
    if (!open) return;
    setFailed(false);
    load(m.id).then(setInvite, () => setFailed(true));
  }, [open, load, m.id]);
  return (
    <Dialog open={open} onClose={onClose} title={f.invite.title(m.name)}>
      {invite ? <InviteCard name={m.name} invite={invite} pending={m.status === "pending"} onDone={onClose} /> : <p className="py-4 text-sm text-ink-2">{failed ? f.invite.loadFailed : t.common.loading}</p>}
    </Dialog>
  );
}

export function EditMember({ open, onClose, m, fam }: { open: boolean; onClose: () => void; m: FamilyMember; fam: ReturnType<typeof useFamily> }) {
  const uid = useId();
  const [name, setName] = useState(m.name);
  const [email, setEmail] = useState(m.email);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const emailChanged = email.trim().toLowerCase() !== m.email;
  const errField = error ? errorField(error) : undefined;
  const f = t.home.family;
  const { dirty, markClean } = useDirtyForm([name, email]);
  // Fresh form every time it opens: a discarded edit doesn't come back.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset only when it opens, not when the list reloads
  useEffect(() => {
    if (!open) return;
    setName(m.name);
    setEmail(m.email);
    setError(null);
    markClean();
  }, [open]);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const patch = { ...(name.trim() !== m.name ? { name: name.trim() } : {}), ...(emailChanged ? { email: email.trim() } : {}) };
      if (Object.keys(patch).length) await fam.update(m.id, patch);
      toast.success(emailChanged ? f.savedEmail : f.saved);
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onClose={onClose} dirty={dirty} title={f.editTitle(m.name)}>
      <form onSubmit={save} className="grid gap-3 pb-2" noValidate>
        <div>
          <label className="label" htmlFor={`${uid}-name`}>
            {f.name}
          </label>
          <input id={`${uid}-name`} className="field" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} autoComplete="off" aria-required aria-invalid={errField === "name"} aria-describedby={errField === "name" ? `${uid}-err` : undefined} />
        </div>
        <div>
          <label className="label" htmlFor={`${uid}-email`}>
            {f.email}
          </label>
          <input id={`${uid}-email`} className="field" type="email" inputMode="email" value={email} maxLength={254} onChange={(e) => setEmail(e.target.value)} autoComplete="off" aria-required aria-invalid={errField === "email"} aria-describedby={errField === "email" ? `${uid}-err` : undefined} />
          {emailChanged && <p className="mt-1.5 text-xs text-ink-3">{f.emailChange}</p>}
        </div>
        {error && <p id={`${uid}-err`} role="alert" className="text-sm problem">{error}</p>}
        <button type="submit" className="btn btn-primary justify-self-start" disabled={busy}>
          {busy ? t.common.saving : t.common.save}
        </button>
      </form>
    </Dialog>
  );
}
