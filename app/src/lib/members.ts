/**
 * The trip's members and invitations (the People page): who is on the trip, in which role, and who has been invited.
 *
 *   const m = useMembers();
 *   m.members / m.invitations                 // null until loaded
 *   await m.invite({ email, name, role })     // POST /api/trip/invitations: emailed, and the link comes back
 *   await m.resend(inv) / m.withdraw(id) / m.setRole(userId, role) / m.remove(userId)
 *
 * Not queued: an invitation sent while offline would be a promise nobody keeps, so these calls need a connection and say so.
 * The Worker is the gate (an owner invites any role, a traveler only followers; only an owner changes roles or removes people);
 * the page mirrors those rules so nobody is offered what would be refused. Errors throw with a sentence ready to show.
 */
import { useCallback, useEffect, useState } from "react";
import { t } from "@/i18n";
import { PREVIEW_READ_ONLY_ERROR, type Lang } from "@/shared/api";
import { isMe } from "./identity";
import { usePeople } from "./people";

export type MemberRole = "owner" | "traveler" | "follower";
export const MEMBER_ROLES: readonly MemberRole[] = ["owner", "traveler", "follower"];

export interface Member {
  user_id: string;
  name: string;
  role: MemberRole;
  added_by: string | null;
  /** Only an owner is sent addresses. */
  email?: string;
}
export interface Invitation {
  id: string;
  email: string;
  role: MemberRole;
  display_name: string;
  invited_by: string | null;
  invited_by_id?: string | null;
  created_at: string;
  expires_at: string;
  status: "pending" | "accepted" | "revoked" | "expired";
}
/** What the invitations route answers: the link, and whether the email could be sent (it is `false` on a 502, with the link still here). */
export interface Issued {
  id: string;
  link: string;
  expires_at: string;
  email: string;
  role: MemberRole;
  name: string;
  emailed: boolean;
}
export interface InviteInput {
  email: string;
  name: string;
  role: MemberRole;
  lang?: Lang;
}

/** A refused or failed call: `status` 0 is "could not reach the server"; `issued` is set when the invitation exists but its email could not be sent. */
export class MembersError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly issued?: Issued,
  ) {
    super(message);
  }
}

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      credentials: "same-origin",
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new MembersError(t.members.offlineNotice, 0);
  }
  const json = (await res.json().catch(() => ({}))) as T & { error?: string; code?: string };
  if (res.status === 502 && json.code === "send_failed") throw new MembersError(t.members.linkNotEmailed, 502, json as unknown as Issued);
  if (!res.ok) {
    if (json.error === PREVIEW_READ_ONLY_ERROR) throw new MembersError(t.people.errors.preview, res.status);
    if (res.status === 403) throw new MembersError(t.members.forbidden, 403);
    if (res.status === 409 && /at least one owner/i.test(json.error ?? "")) throw new MembersError(t.members.lastOwnerError, 409);
    const msg = (json.error ?? "").replace(/^(email|name|body|role): /, "");
    throw new MembersError(msg ? msg.charAt(0).toUpperCase() + msg.slice(1) : t.members.failed, res.status);
  }
  return json;
}

export function useMembers() {
  const people = usePeople();
  const enabled = people.isTraveler && people.connection === "online";
  const [members, setMembers] = useState<Member[] | null>(null);
  const [invitations, setInvitations] = useState<Invitation[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!enabled) return;
    try {
      const [m, i] = await Promise.all([call<{ members: Member[] }>("GET", "/api/trip/members"), call<{ invitations: Invitation[] }>("GET", "/api/trip/invitations")]);
      setMembers(m.members);
      setInvitations(i.invitations);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [enabled]);
  useEffect(() => {
    void reload();
  }, [reload]);

  const after = useCallback(
    async <T,>(p: Promise<T>) => {
      try {
        return await p;
      } finally {
        await reload();
      }
    },
    [reload],
  );

  return {
    members,
    invitations,
    error,
    enabled,
    reload,
    invite: (i: InviteInput) => after(call<Issued>("POST", "/api/trip/invitations", i)),
    /** A fresh link for the same person: the earlier one stops working. */
    resend: (i: Pick<Invitation, "email" | "role" | "display_name">, lang?: Lang) => after(call<Issued>("POST", "/api/trip/invitations", { email: i.email, role: i.role, name: i.display_name, ...(lang ? { lang } : {}) })),
    withdraw: (id: string) => after(call<{ ok: true }>("DELETE", `/api/trip/invitations/${encodeURIComponent(id)}`)),
    setRole: (userId: string, role: MemberRole) => after(call<{ ok: true }>("PATCH", `/api/trip/members/${encodeURIComponent(userId)}`, { role })),
    /** A member's display name: their own, or anyone's for an owner (the Worker checks both, and that the name is free on this trip). */
    rename: (userId: string, name: string) => after(call<{ ok: true }>("PATCH", `/api/trip/members/${encodeURIComponent(userId)}`, { display_name: name })),
    remove: (userId: string) => after(call<{ ok: true }>("DELETE", `/api/trip/members/${encodeURIComponent(userId)}`)),
  };
}

// ---- what a role may do: the same rules the Worker enforces (worker/account-routes.ts), so the page offers only what would be accepted ----

/** Roles a person in `role` may invite: an owner any, a traveler followers, a follower nobody. */
export const invitableRoles = (role: MemberRole): MemberRole[] => (role === "owner" ? ["owner", "traveler", "follower"] : role === "traveler" ? ["follower"] : []);
/** Only an owner changes roles or removes people. */
export const canManage = (role: MemberRole) => role === "owner";
/** Withdrawing: an owner any invitation, anyone else their own. Resending: an owner any, a traveler a follower's. */
export const canWithdraw = (role: MemberRole, invitation: Pick<Invitation, "invited_by" | "invited_by_id">, me: { id?: string | null; name?: string | null }) => role === "owner" || isMe(me, invitation.invited_by_id, invitation.invited_by);
export const canResend = (role: MemberRole, invitation: Pick<Invitation, "role">) => role === "owner" || (role === "traveler" && invitation.role === "follower");
/** The last owner cannot be demoted or removed (the Worker refuses it; the page says why instead of offering it). */
export const isLastOwner = (members: readonly Member[], m: Member) => m.role === "owner" && members.filter((x) => x.role === "owner").length === 1;
