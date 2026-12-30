import clsx from "clsx";
import { Check, ChevronRight, Clock3, Copy, Mail, Paperclip, RefreshCw } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { t } from "@/i18n";
import { Avatar } from "@/components/Avatar";
import { EmptyState } from "@/components/EmptyState";
import { timeAgo } from "@/lib/dates";
import { useConfirmFocus } from "@/lib/confirm-focus";
import { usePeople } from "@/lib/people";
import { api } from "@/lib/people-api";
import { toast } from "@/lib/toast";
import { useFinishByHand } from "@/lib/finish-by-hand";
import { emailDoneWrite } from "@/lib/people-writes";
import { FileRow } from "./Tickets";
import { withAssistantName } from "@/components/AssistantName";
import { ASSISTANT_DISPLAY_NAME, noAssistant } from "@/lib/assistant";
import { useNow } from "@/lib/clock";
import { tripReadOnly } from "@/shared/api";
import { WAIT_DAYS, waitedOver } from "@/shared/waits";

/**
 * Forwarded booking emails: the address to forward to, and what has arrived.
 * `enabled` is false for family members, and until email forwarding is set up (BOOKINGS_EMAIL)
 * or something has arrived. Pending = still being added (no `synced_at`).
 */
export function useForwardedEmails() {
  const people = usePeople();
  const given = people.state?.triage?.bookings_email ?? undefined;
  const emails = people.emails;
  const pending = emails.filter((e) => !e.synced_at);
  const done = emails.filter((e) => e.synced_at);
  const byHand = noAssistant(people.state?.triage);
  // With no assistant to read an email, forwarding is worth it for its files alone: with nowhere to keep them, nobody is asked to.
  const address = byHand && !people.state?.triage?.files_enabled ? undefined : given;
  const enabled = !people.isFamily && (!!address || emails.length > 0);
  return { enabled, address, emails, pending, done, byHand };
}

export async function copyAddress(address: string) {
  const f = t.collab.forward;
  try {
    await navigator.clipboard.writeText(address);
    toast.success(f.copied);
  } catch {
    toast.error(f.copyFailed);
  }
}

/**
 * Top of the Bookings page: one compact line (two on a phone) with the forwarding address and Copy,
 * plus "1 email being added" while forwarded emails are still being worked in (taps to the Emails tab).
 * Hidden for family members and when no address is set up.
 */
export function ForwardStrip({ onShowEmails, className }: { onShowEmails?: () => void; className?: string }) {
  const { enabled, address, pending, byHand } = useForwardedEmails();
  if (!enabled || !address) return null;
  const f = t.collab.forward;
  const h = t.byHand.forward;
  return (
    <section aria-label={f.title} className={clsx("flex flex-wrap items-center gap-x-2.5 rounded-2xl border border-dashed border-line px-3 py-2 sm:gap-x-3 sm:px-4", className)}>
      <Mail size={18} className="shrink-0 text-accent" aria-hidden />
      {/* At least 16rem beside the buttons; with less (large text) the buttons move under it (roadmap D.18). */}
      <p className="min-w-0 flex-1 text-meta leading-snug text-ink-2 max-sm:basis-[calc(100%-2rem)] sm:basis-64 sm:text-sm">
        <span className="sm:hidden">{(byHand ? h : f).shortPhone}</span>
        <span className="hidden sm:inline">{(byHand ? h : f).short}</span> <span className="font-semibold text-ink select-all [overflow-wrap:anywhere]">{address}</span>
      </p>
      {/* Phone: its own line under the text. Wider: on the same line, before Copy. */}
      {pending.length > 0 && onShowEmails && (
        <button
          type="button"
          onClick={onShowEmails}
          className="press hit order-last ml-7 inline-flex min-h-8 basis-full items-center gap-1.5 text-xs font-medium text-highlight hover:underline sm:order-none sm:ml-0 sm:basis-auto"
        >
          {byHand ? <Mail size={14} aria-hidden /> : <Clock3 size={14} aria-hidden />}
          {byHand ? h.kept(pending.length) : f.beingAdded(pending.length)}
          <ChevronRight size={14} aria-hidden />
        </button>
      )}
      <button type="button" onClick={() => copyAddress(address)} aria-label={f.copyAddress} className="btn btn-secondary btn-sm shrink-0 max-sm:mt-1 max-sm:ml-7">
        <Copy size={14} aria-hidden />
        <span>{f.copy}</span>
      </button>
      <ReplaceAddress />
    </section>
  );
}

/**
 * The trip owner's "New address": the old address stops working at once, so it asks first (Keep / New address).
 * Nobody else sees it; the worker refuses anyone but the owner too (worker/booking-address.ts).
 */
function ReplaceAddress() {
  const people = usePeople();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const { triggerRef, keepRef } = useConfirmFocus(confirm);
  const f = t.collab.forward;
  if (!people.viewer?.admin || tripReadOnly(people.viewer)) return null;
  const replace = async () => {
    setBusy(true);
    try {
      await api("POST", "/api/booking-address/rotate");
      await people.refresh();
      setConfirm(false);
      toast.success(f.replaced);
    } catch {
      toast.error(f.replaceFailed);
    } finally {
      setBusy(false);
    }
  };
  if (!confirm)
    return (
      <button ref={triggerRef} type="button" onClick={() => setConfirm(true)} disabled={!people.online} className="btn btn-ghost btn-sm shrink-0">
        <RefreshCw size={14} aria-hidden />
        <span>{f.replace}</span>
      </button>
    );
  return (
    <div className="flex basis-full flex-wrap items-center gap-2 border-t border-line pt-2" role="group" aria-label={f.replace}>
      <p className="min-w-0 flex-1 text-meta leading-snug text-ink-2 sm:text-sm">{f.replaceWarning}</p>
      <button ref={keepRef} type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirm(false)} disabled={busy}>
        {f.keep}
      </button>
      <button type="button" className="btn btn-sm bg-accent text-on-accent" onClick={replace} disabled={busy}>
        {f.replace}
      </button>
    </div>
  );
}

/** The Emails tab: emails still being added first, then the ones already filed. */
export function ForwardedEmailList() {
  const people = usePeople();
  const { address, pending, done, byHand } = useForwardedEmails();
  const f = t.collab.forward;
  const h = t.byHand.forward;
  const canFinish = useFinishByHand();
  const now = useNow(60_000);
  // Files from an email that hasn't been filed under a booking yet (filed ones show on the booking).
  const unfiled = (emailId: string) => people.attachments.filter((a) => a.email_id === emailId && !a.target_id);

  if (pending.length + done.length === 0)
    return (
      <EmptyState
        compact
        title={f.noneTitle}
        body={address ? (byHand ? h : f).noneBody(address) : undefined}
        action={
          address && (
            <button type="button" onClick={() => copyAddress(address)} className="btn btn-secondary btn-sm">
              <Copy size={14} aria-hidden /> {f.copyAddress}
            </button>
          )
        }
      />
    );

  const row = (e: (typeof pending)[number]) => (
    <li key={e.id} className={clsx("flex items-start gap-2 rounded-lg px-3 py-2 text-sm", e.synced_at || byHand ? "bg-sunken" : "bg-highlight-soft")}>
      {e.synced_at ? <Check size={16} className="mt-0.5 shrink-0 text-positive" aria-hidden /> : byHand ? <Mail size={16} className="mt-0.5 shrink-0 text-ink-3" aria-hidden /> : <Clock3 size={16} className="mt-0.5 shrink-0 text-highlight" aria-hidden />}
      <div className="min-w-0 [overflow-wrap:anywhere]">
        <div className="text-ink">
          <Avatar name={e.user} size={16} className="mr-1 -translate-y-px" />
          <span id={`email-${e.id}`} className="font-medium">{e.subject}</span>
          {e.attachments.length > 0 && <Paperclip size={12} className="ml-1 inline text-ink-3" aria-label={f.hasAttachments} />}
        </div>
        <div className="text-xs text-ink-3">{e.synced_at ? (e.result ?? (e.finished_by_hand ? t.byHand.finish.dealt : f.logged)) : (byHand ? h : f).forwardedBy(e.user, timeAgo(e.received_at))}</div>
        {/* Nobody will read it: what to do is said at once, not after a wait. */}
        {!e.synced_at && byHand && <p className="mt-1 text-xs text-ink-2">{t.byHand.waits.email(t.common.act.booked)}</p>}
        {!e.synced_at && canFinish && (
          <button
            type="button"
            className="btn btn-secondary btn-sm mt-2"
            aria-describedby={`email-${e.id}`}
            onClick={() => void people.write(emailDoneWrite, { id: e.id }, { toast: t.byHand.finish.emailDone }).catch(() => {})}
          >
            <Check size={14} aria-hidden /> {t.byHand.finish.email}
          </button>
        )}
        {!e.synced_at && !byHand && waitedOver(e.received_at, WAIT_DAYS.email, now) && (
          <p data-email-waiting={e.id} className="mt-1 text-xs text-ink-2">
            {withAssistantName(t.collab.waits.email(ASSISTANT_DISPLAY_NAME, t.common.act.booked), true)}
          </p>
        )}
        {e.target_id && (
          <Link to={`/bookings?tab=booked&open=${encodeURIComponent(e.target_id)}`} className="hit mt-0.5 inline-flex items-center gap-0.5 text-xs font-medium text-accent hover:underline">
            {f.seeBooking} <ChevronRight size={12} aria-hidden />
          </Link>
        )}
        {unfiled(e.id).length > 0 && (
          <ul className="mt-1.5 grid gap-1.5" aria-label={f.filesFromEmail}>
            {unfiled(e.id).map((a) => (
              <FileRow key={a.id} a={a} />
            ))}
          </ul>
        )}
      </div>
    </li>
  );

  return (
    <ul className="grid gap-2" aria-label={f.log}>
      {pending.map(row)}
      {done.map(row)}
    </ul>
  );
}
