/**
 * One row that offers to turn notifications on (post-trip review D1, UX finding U1). The same component sits on
 * traveler Home (every mode, under the proposals strip), Approvals, and family Now and Journal:
 *
 *   <NotifyPrompt />
 *
 * - Renders nothing when the server has no push keys, for a preview, when notifications are already on, when this
 *   device can do neither push nor email, or once dismissed.
 * - [Turn on] runs the same flow as Settings → Notifications: the browser asks for permission only on that tap.
 * - On an iPhone browser tab (Safari allows push only from the Home Screen) it shows the Add to Home Screen steps.
 * - "Not now" is remembered for the person, on every device they use (the server keeps the count; this device keeps
 *   a copy so it also holds offline). The offer comes back once, and only once, when a proposal is waiting on a traveler.
 */
import { Bell, X } from "lucide-react";
import { useEffect, useState } from "react";
import { usePendingApprovals } from "@/components/collab/NavBadge";
import { t } from "@/i18n";
import { loadNotify, permission, pushSupport, saveNotifyPrefs, saveNotifyPromptDismissals, subscribeDevice } from "@/lib/notify";
import { usePeople } from "@/lib/people";
import { toast } from "@/lib/toast";
import { MAX_PROMPT_DISMISSALS, type NotifyState } from "@/shared/notify";
import { tripSettings } from "@/shared/trip-settings";
import { tripReadOnly } from "@/shared/api";
import { iconOnly } from "@/components/ui/iconOnly";

const key = (email: string) => `${tripSettings().storagePrefix}:notify-prompt:${email.trim().toLowerCase()}`;

/** How many times this person said "Not now", as this device remembers it (the server's count wins when it is higher). */
export function promptDismissals(email: string): number {
  try {
    return Number(localStorage.getItem(key(email)) ?? 0) || 0;
  } catch {
    return 0;
  }
}
function dismiss(email: string, n: number) {
  try {
    localStorage.setItem(key(email), String(n));
  } catch {
    // Storage blocked: it shows again next visit.
  }
}

/** Whether to offer: never dismissed, or dismissed once and a proposal is now waiting on me. */
export const shouldOffer = (dismissals: number, waiting: number) => dismissals === 0 || (dismissals === 1 && waiting > 0);

export function NotifyPrompt({ className }: { className?: string }) {
  const people = usePeople();
  const waiting = usePendingApprovals();
  const viewer = people.viewer;
  const email = viewer && !tripReadOnly(viewer) ? viewer.email : undefined;
  const [data, setData] = useState<NotifyState | null>(null);
  const [dismissals, setDismissals] = useState(() => (email ? promptDismissals(email) : 0));
  const [busy, setBusy] = useState(false);
  const [install, setInstall] = useState(false);

  useEffect(() => {
    if (!email) return;
    setDismissals(promptDismissals(email));
    let live = true;
    loadNotify().then(
      (d) => live && setData(d),
      () => live && setData(null),
    );
    return () => {
      live = false;
    };
  }, [email]);

  if (!email || !data?.configured || data.prefs.enabled) return null;
  const support = pushSupport();
  const pushHere = support === "supported" && permission() !== "denied";
  if (!pushHere && support !== "needs-install" && !data.email_fallback) return null;
  const said = Math.max(dismissals, data.prompt_dismissals ?? 0);
  if (!shouldOffer(said, people.isFamily ? 0 : waiting)) return null;
  const p = t.notify.prompt;

  async function turnOn() {
    if (!pushHere && support === "needs-install" && !data?.email_fallback) {
      setInstall(true);
      return;
    }
    setBusy(true);
    try {
      if (pushHere) {
        const result = await subscribeDevice(data!.public_key!);
        if (result !== "granted") {
          toast(result === "denied" ? t.notify.blocked : t.notify.notAllowed);
          return;
        }
      }
      const prefs = await saveNotifyPrefs({ enabled: true });
      setData((d) => (d ? { ...d, prefs } : d));
      toast.success(p.on);
    } catch {
      toast.error(t.notify.saveFailed);
    } finally {
      setBusy(false);
    }
  }

  const notNow = () => {
    const n = Math.min(said + 1, MAX_PROMPT_DISMISSALS);
    dismiss(email, n);
    setDismissals(n);
    // Best effort: offline or failing, this device still remembers, and the next "Not now" sends the count again.
    saveNotifyPromptDismissals(n).catch(() => {});
  };

  return (
    <section aria-label={t.notify.title} className={"card flex items-start gap-3 px-4 py-3 " + (className ?? "")}>
      <Bell size={18} className="mt-0.5 shrink-0 text-accent" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="text-meta text-ink">{people.isFamily ? p.family : p.traveler}</p>
        {install ? (
          <div className="mt-2 text-meta text-ink-2">
            <p className="font-medium text-ink">{p.installTitle}</p>
            <ol className="mt-1 list-decimal space-y-0.5 pl-4">
              {p.installSteps.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ol>
          </div>
        ) : (
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <button type="button" className="btn btn-secondary btn-sm min-h-11" disabled={busy} onClick={() => void turnOn()}>
              {busy ? p.turningOn : p.turnOn}
            </button>
          </div>
        )}
      </div>
      <button type="button" className="btn btn-ghost -mt-1 -mr-2 size-11 shrink-0 rounded-full p-0" aria-label={p.notNow} title={p.notNow} {...iconOnly("close")} onClick={notNow}>
        <X size={18} aria-hidden />
      </button>
    </section>
  );
}
