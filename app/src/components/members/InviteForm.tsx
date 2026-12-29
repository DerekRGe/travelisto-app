import { UserPlus } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { focusInvalid } from "@/components/Dialog";
import { errorField } from "@/components/family/FollowerRows";
import { t } from "@/i18n";
import { useDraft } from "@/lib/drafts";
import type { useFamily } from "@/lib/family";
import { invitableRoles, MembersError, type InviteInput, type Issued, type MemberRole } from "@/lib/members";
import { toast } from "@/lib/toast";
import type { FamilyInvite, Lang } from "@/shared/api";
import { tripSettings } from "@/shared/trip-settings";

/**
 * Invite someone: a name, the email they'll sign in with, a role, and their language. What the form offers mirrors what the Worker
 * accepts (an owner invites any role, a traveler only followers); the Worker is what actually refuses. A follower goes through the
 * follower list (`fam.add`: the cap, and a second traveler's approval unless the trip turned it off); a traveler or owner is a direct
 * invitation. Either way the person gets an email and the link is shown to copy.
 */
export function InviteForm({
  myRole,
  fam,
  invite,
  onFollower,
  onIssued,
}: {
  myRole: MemberRole;
  fam: ReturnType<typeof useFamily>;
  invite: (i: InviteInput) => Promise<Issued>;
  /** A follower was added through the follower list: the message to send them, and whether they still wait for approval. */
  onFollower: (name: string, invite: FamilyInvite, pending: boolean) => void;
  /** A direct invitation was made (or made but not emailed: `issued.emailed` is false). */
  onIssued: (issued: Issued) => void;
}) {
  const uid = useId();
  const roles = invitableRoles(myRole);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<MemberRole>(roles.at(-1) ?? "follower");
  const [lang, setLang] = useState<Lang>("en");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; fields: ("name" | "email")[] } | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const m = t.members;
  const f = t.home.family;
  const approvalOn = tripSettings().followerApproval !== "none";
  const draft = useDraft("people-invite", { name, email, lang, role }, { dirty: !!(name.trim() || email.trim()) });
  const { load: loadDraft } = draft;
  // biome-ignore lint/correctness/useExhaustiveDependencies: restore once; the roles do not change while the page is open
  useEffect(() => {
    const d = loadDraft();
    if (!d) return;
    setName(d.name);
    setEmail(d.email);
    setLang(d.lang);
    if (roles.includes(d.role)) setRole(d.role);
  }, [loadDraft]);

  if (roles.length === 0) return null;
  const nameBad = !!error?.fields.includes("name");
  const emailBad = !!error?.fields.includes("email");
  // Only what happens to this invitation (roadmap D.14, O-F22): a direct invitation is an email with a link; a follower an owner adds,
  // or any follower while approval is off, signs in at once with a code; otherwise another traveler approves first.
  const help = role === "follower" ? (myRole === "owner" || !approvalOn ? m.inviteHelpNoApproval : m.inviteHelpApproval) : m.inviteHelpOwner;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !email.trim()) {
      const fields = [...(!name.trim() ? (["name"] as const) : []), ...(!email.trim() ? (["email"] as const) : [])];
      setError({ message: m.inviteNameAndEmail, fields });
      focusInvalid((fields[0] === "name" ? nameRef : emailRef).current);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (role === "follower") {
        const made = await fam.add({ name: name.trim(), email: email.trim(), lang });
        onFollower(made.name, made.invite, made.status === "pending");
        toast.success(made.status === "active" ? f.addedNow(made.name) : f.added(made.name));
      } else {
        const issued = await invite({ name: name.trim(), email: email.trim(), role, lang });
        onIssued(issued);
      }
      draft.clear();
      setName("");
      setEmail("");
      setLang("en");
    } catch (err) {
      if (err instanceof MembersError && err.issued) {
        // The invitation exists; only the email failed. Show the link so it can be sent by hand.
        onIssued({ ...err.issued, emailed: false });
        draft.clear();
        setName("");
        setEmail("");
      } else {
        const message = (err as Error).message;
        const field = errorField(message);
        setError({ message, fields: field ? [field] : [] });
        if (field) focusInvalid((field === "name" ? nameRef : emailRef).current);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="card grid gap-3 p-4 sm:p-5" aria-labelledby={`${uid}-h`} noValidate>
      <h2 id={`${uid}-h`} className="font-display text-xl font-medium">
        {m.inviteTitle}
      </h2>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor={`${uid}-name`}>
            {m.inviteName}
          </label>
          <input id={`${uid}-name`} ref={nameRef} className="field" placeholder={m.inviteNamePlaceholder} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} autoComplete="off" aria-required aria-invalid={nameBad} aria-describedby={nameBad ? `${uid}-err` : undefined} />
        </div>
        <div>
          <label className="label" htmlFor={`${uid}-email`}>
            {m.inviteEmail}
          </label>
          <input
            id={`${uid}-email`}
            ref={emailRef}
            className="field"
            type="email"
            inputMode="email"
            placeholder={f.emailPlaceholder}
            value={email}
            maxLength={254}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="off"
            aria-required
            aria-invalid={emailBad}
            aria-describedby={emailBad ? `${uid}-err` : undefined}
          />
        </div>
        {roles.length > 1 && (
          <div>
            <label className="label" htmlFor={`${uid}-role`}>
              {m.inviteRole}
            </label>
            <select id={`${uid}-role`} className="field" value={role} onChange={(e) => setRole(e.target.value as MemberRole)}>
              {roles.map((r) => (
                <option key={r} value={r}>
                  {m.roles[r]}
                </option>
              ))}
            </select>
          </div>
        )}
        {tripSettings().languages.length > 1 && (
          <div>
            <label className="label" htmlFor={`${uid}-lang`}>
              {m.inviteLang}
            </label>
            <select id={`${uid}-lang`} className="field" value={lang} onChange={(e) => setLang(e.target.value as Lang)}>
              <option value="en">English</option>
              <option value="es-MX" lang="es-MX">
                Español
              </option>
            </select>
          </div>
        )}
      </div>
      <p className="text-sm text-ink-3">{m.roleBlurb[role]}</p>
      {error ? (
        <p id={`${uid}-err`} role="alert" className="text-sm problem">
          {error.message}
        </p>
      ) : (
        <p className="text-sm text-ink-3">{help}</p>
      )}
      <button type="submit" className="btn btn-primary justify-self-start" disabled={busy}>
        <UserPlus size={16} aria-hidden /> {busy ? m.inviting : m.inviteSend}
      </button>
    </form>
  );
}
