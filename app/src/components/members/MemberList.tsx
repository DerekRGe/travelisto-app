import { Pencil, Share2, Trash2 } from "lucide-react";
import { useId, useState } from "react";
import { EditMember, InviteDialog } from "@/components/family/FollowerRows";
import { SectionTitle } from "@/components/PageHeader";
import { t } from "@/i18n";
import { isMe } from "@/lib/identity";
import { useConfirmFocus } from "@/lib/confirm-focus";
import type { useFamily } from "@/lib/family";
import { canManage, isLastOwner, MEMBER_ROLES, type Member, type MemberRole, type useMembers } from "@/lib/members";
import { usePeople } from "@/lib/people";
import { toast } from "@/lib/toast";
import type { FamilyMember } from "@/shared/api";
import { iconOnly } from "@/components/ui/iconOnly";

const BADGE: Record<MemberRole, string> = {
  owner: "bg-accent-soft text-accent",
  traveler: "bg-positive-soft text-positive",
  follower: "bg-sunken text-ink-2",
};

/** The role as a small badge: its word always, never colour alone. */
export function RoleBadge({ role }: { role: MemberRole }) {
  return <span className={`inline-block rounded-full px-2 py-px text-xs font-semibold ${BADGE[role]}`}>{t.members.roles[role]}</span>;
}

/**
 * Everyone on the trip, grouped Owners, Travelers, Followers. An owner also sees addresses and can change roles and remove people.
 * A follower who was added through the follower list keeps what that list gave them: whoever added them (or an owner) can show their
 * invite message, and whoever added them can rename them, change their address or remove them.
 */
export function MemberList({ members, myRole, myName, myId, api, fam }: { members: Member[]; myRole: MemberRole; myName: string | undefined; myId?: string | null; api: ReturnType<typeof useMembers>; fam: ReturnType<typeof useFamily> }) {
  const m = t.members;
  const famRows = fam.state?.members.filter((x) => x.status === "active") ?? [];
  return (
    <div className="space-y-8">
      {MEMBER_ROLES.map((role) => {
        const group = members.filter((x) => x.role === role);
        if (!group.length && role === "owner") return null;
        return (
          <section key={role} aria-label={m.groups[role]}>
            <SectionTitle aside={group.length ? m.count(group.length) : undefined}>{m.groups[role]}</SectionTitle>
            {group.length ? (
              <ul className="grid gap-2">
                {group.map((x) => (
                  <MemberRow key={x.user_id} member={x} members={members} myRole={myRole} myName={myName} myId={myId} api={api} fam={fam} famRow={x.role === "follower" ? famRows.find((r) => r.name === x.name) : undefined} />
                ))}
              </ul>
            ) : (
              <p className="text-sm text-ink-3">{role === "follower" ? t.empty.people.noFollowers : t.empty.people.noTravelers}</p>
            )}
          </section>
        );
      })}
    </div>
  );
}

function MemberRow({
  member: x,
  members,
  myRole,
  myName,
  myId,
  api,
  fam,
  famRow,
}: {
  member: Member;
  members: Member[];
  myRole: MemberRole;
  myName: string | undefined;
  myId?: string | null;
  api: ReturnType<typeof useMembers>;
  fam: ReturnType<typeof useFamily>;
  famRow: FamilyMember | undefined;
}) {
  const m = t.members;
  const uid = useId();
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [inviting, setInviting] = useState(false);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A member changes their own name, an owner anyone's (a follower added through the follower list is renamed there, by Edit).
  const [renaming, setRenaming] = useState(false);
  const [newName, setNewName] = useState("");
  const people = usePeople();
  const { triggerRef, keepRef, land } = useConfirmFocus(confirming);
  const mine = isMe({ id: myId, name: myName }, x.user_id, x.name);
  const manage = canManage(myRole);
  const last = isLastOwner(members, x);
  const addedByMe = !!famRow && isMe({ id: myId, name: myName }, famRow.added_by_id, famRow.added_by);
  // An owner removes anyone (the Worker also drops the follower-list entry); the traveler who added a follower removes them through that list.
  const canRemove = manage ? !last : addedByMe;
  const canRename = (mine || manage) && !addedByMe;

  const run = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      toast.success(done);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };
  const rename = async () => {
    const name = newName.trim();
    if (!name || name === x.name) return setRenaming(false);
    setBusy(true);
    setError(null);
    try {
      await api.rename(x.user_id, name);
      // My own name is also what the rest of the app shows for me: read it again.
      if (mine) await people.refresh();
      toast.success(m.renamed(name));
      setRenaming(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="card grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 p-4">
      <span className="min-w-0">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {/* No role badge: the section heading already says the role, and an owner has the role select (roadmap D.14, O-F20). */}
          <span className="font-semibold">{x.name}</span>
          {mine && <span className="text-sm text-ink-3">({m.you})</span>}
        </span>
        {x.email && <span className="block text-sm [overflow-wrap:anywhere] text-ink-2">{x.email}</span>}
        {x.added_by && <span className="block text-sm text-ink-3">{t.home.family.addedBy(x.added_by)}</span>}
      </span>
      {!confirming && !renaming && (
        // On the name row from 640px; under it on a phone, where the name and address need the width.
        <span className="col-span-2 flex empty:hidden flex-wrap items-center justify-end gap-1 sm:col-span-1 sm:col-start-2 sm:row-start-1">
          {manage && (
            <>
              <label className="sr-only" htmlFor={`${uid}-role`}>
                {m.changeRole(x.name)}
              </label>
              <select
                id={`${uid}-role`}
                className="field !min-h-9 !w-auto !py-1 text-sm"
                value={x.role}
                disabled={busy || last}
                onChange={(e) => {
                  const role = e.target.value as MemberRole;
                  void run(() => api.setRole(x.user_id, role), m.roleChanged(x.name, m.roles[role]));
                }}
              >
                {MEMBER_ROLES.map((r) => (
                  <option key={r} value={r}>
                    {m.roles[r]}
                  </option>
                ))}
              </select>
            </>
          )}
          {famRow && (manage || addedByMe) && (
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => setInviting(true)} aria-label={t.home.family.invite.showFor(x.name)}>
              <Share2 size={16} aria-hidden /> {t.home.family.invite.show}
            </button>
          )}
          {canRename && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={busy}
              onClick={() => {
                setNewName(x.name);
                setError(null);
                setRenaming(true);
              }}
              aria-label={m.renameFor(x.name)}
            >
              <Pencil size={16} aria-hidden /> {m.rename}
            </button>
          )}
          {addedByMe && (
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => setEditing(true)} aria-label={t.home.family.editTitle(x.name)}>
              <Pencil size={16} aria-hidden /> {t.common.edit}
            </button>
          )}
          {canRemove && (
            <button ref={triggerRef} type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => setConfirming(true)} aria-label={m.removeFor(x.name)} title={m.remove} {...iconOnly("remove")}>
              <Trash2 size={16} aria-hidden />
            </button>
          )}
        </span>
      )}
      {renaming && (
        <form
          className="col-span-2 flex flex-wrap items-end justify-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void rename();
          }}
        >
          <span className="min-w-0 flex-[1_1_12rem]">
            <label className="block text-sm text-ink-2" htmlFor={`${uid}-name`}>
              {m.renameLabel}
            </label>
            <input id={`${uid}-name`} className="field" value={newName} maxLength={60} autoFocus autoComplete="off" onChange={(e) => setNewName(e.target.value)} disabled={busy} />
          </span>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setRenaming(false)} disabled={busy}>
            {m.cancel}
          </button>
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !newName.trim()}>
            {t.common.save}
          </button>
        </form>
      )}
      {manage && last && <p className="col-span-2 text-sm text-ink-3">{m.lastOwner}</p>}
      {confirming && (
        <span className="col-span-2 flex flex-wrap items-center justify-end gap-2">
          <span className="min-w-0 flex-[1_1_12rem] text-sm text-ink-2">{m.removeQuestion(x.name)}</span>
          <button ref={keepRef} type="button" className="btn btn-secondary btn-sm" onClick={() => setConfirming(false)} disabled={busy}>
            {m.cancel}
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={busy}
            onClick={() => {
              land();
              void run(() => (manage ? api.remove(x.user_id) : fam.remove(famRow!.id)).then(() => Promise.all([api.reload(), fam.reload()])), m.removed(x.name));
            }}
          >
            {m.remove}
          </button>
        </span>
      )}
      {error && (
        <p role="alert" className="col-span-2 text-sm problem">
          {error}
        </p>
      )}
      {famRow && (manage || addedByMe) && <InviteDialog open={inviting} onClose={() => setInviting(false)} m={famRow} fam={fam} />}
      {addedByMe && famRow && <EditMember open={editing} onClose={() => setEditing(false)} m={famRow} fam={fam} />}
    </li>
  );
}
