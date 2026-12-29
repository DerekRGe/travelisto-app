/**
 * Home for family members (a welcome and the parts of the plan they can read), and, for travelers,
 * family members waiting for their approval.
 */
import { Check, X } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { t } from "@/i18n";
import { useConfirmFocus } from "@/lib/confirm-focus";
import { BrandMark } from "@/components/Motif";
import { SectionTitle } from "@/components/PageHeader";
import { awaitingMyApproval, markWelcomeSeen, useFamily } from "@/lib/family";
import { usePhase } from "@/lib/phase";
import { usePeople } from "@/lib/people";
import { toast } from "@/lib/toast";
import { tripSettings } from "@/shared/trip-settings";
import type { FamilyMember } from "@/shared/api";

const WELCOME_KEY = (email: string) => `${tripSettings().storagePrefix}:family-welcome:${email.toLowerCase()}`;

/** Remembered on the server per person (`welcome_seen` on /api/me), and here as a fallback while offline. */
function seen(email: string | undefined, onServer?: boolean): boolean {
  if (!email) return false;
  if (onServer) return true;
  try {
    return localStorage.getItem(WELCOME_KEY(email)) === "1";
  } catch {
    return false;
  }
}

/** A family member's first visit: who added them, what they can see, what stays private. Dismissable. On Now, under where they are. */
export function FamilyWelcome() {
  const { viewer } = usePeople();
  const phase = usePhase();
  const [hidden, setHidden] = useState(() => seen(viewer?.email, viewer?.welcome_seen));
  if (!viewer || hidden || seen(viewer.email, viewer.welcome_seen)) return null;
  const dismiss = () => {
    try {
      localStorage.setItem(WELCOME_KEY(viewer.email), "1");
    } catch {
      // Not remembered on this device; it just shows again next time.
    }
    void markWelcomeSeen();
    setHidden(true);
  };
  const w = t.home.welcome;
  return (
    // Under the page's own answer (where they are), not above it (O-F28): a note on the first visit, not the first screen.
    <section aria-label={w.label} className="card flex gap-4 p-5 sm:p-6">
      <BrandMark size={36} className="hidden shrink-0 sm:block" />
      <div className="min-w-0 space-y-2">
        <h2 className="font-display text-xl font-medium text-balance">{w.title(viewer.name)}</h2>
        <p className="max-w-[60ch] text-ink-2">
          {viewer.added_by ? w.addedYou(viewer.added_by) : w.followAlong}
          {phase.mode === "after" ? w.whatsHereAfter : w.whatsHere}
        </p>
        <p className="text-sm text-ink-3">{w.private}</p>
        <div className="flex flex-wrap gap-2 pt-1">
        <Link to="/itinerary" className="btn btn-primary" onClick={dismiss}>
          {w.seeItinerary}
        </Link>
        <button type="button" className="btn btn-ghost" onClick={dismiss}>
          {w.gotIt}
        </button>
        </div>
      </div>
    </section>
  );
}

export function FamilyRequests() {
  const people = usePeople();
  const fam = useFamily();
  const [busy, setBusy] = useState<string | null>(null);
  const waiting = awaitingMyApproval(fam.state?.members ?? [], { id: people.myId, name: people.me?.name });
  if (!waiting.length) return null;
  const act = async (id: string, what: "approve" | "decline", name: string) => {
    setBusy(id);
    try {
      if (what === "approve") await fam.approve(id);
      else await fam.remove(id);
      toast.success(what === "approve" ? t.home.family.canSignInNow(name) : t.home.family.declined(name));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  return (
    <section aria-label={t.home.familyRequests.title}>
      <SectionTitle
        aside={
          <Link to="/people" className="hit -my-1 inline-block py-1 underline decoration-line-strong underline-offset-2">
            {t.home.familyRequests.family}
          </Link>
        }
      >
        {t.home.familyRequests.title}
      </SectionTitle>
      <ul className="grid gap-2">
        {waiting.map((m) => (
          <RequestRow key={m.id} m={m} busy={busy === m.id} act={act} />
        ))}
      </ul>
    </section>
  );
}

/** One request: Decline swaps to a confirm pair, since declining can't be undone. */
function RequestRow({ m, busy, act }: { m: FamilyMember; busy: boolean; act: (id: string, what: "approve" | "decline", name: string) => void }) {
  const [confirm, setConfirm] = useState(false);
  const { triggerRef, keepRef, land } = useConfirmFocus(confirm);
  return (
    <li className="card flex flex-wrap items-center gap-3 p-4">
      <span className="min-w-0 flex-1">
        <span className="block truncate font-semibold">{m.name}</span>
        <span className="block truncate text-sm text-ink-2" title={m.email}>
          {m.email}
        </span>
        <span className="block text-sm text-ink-3">{t.home.familyRequests.wantsToAdd(m.added_by)}</span>
      </span>
      {confirm ? (
        <span className="flex items-center gap-2">
          <span className="text-sm text-ink-2">{t.home.family.declineQuestion(m.name)}</span>
          <button ref={keepRef} type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => setConfirm(false)}>
            {t.common.cancel}
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={busy}
            onClick={() => {
              land();
              setConfirm(false);
              act(m.id, "decline", m.name);
            }}
          >
            {t.home.family.decline}
          </button>
        </span>
      ) : (
        <span className="flex gap-2">
          <button ref={triggerRef} type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => setConfirm(true)}>
            <X size={14} aria-hidden /> {t.home.family.decline}
          </button>
          <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => act(m.id, "approve", m.name)}>
            <Check size={14} aria-hidden /> {t.home.family.approve}
          </button>
        </span>
      )}
    </li>
  );
}
