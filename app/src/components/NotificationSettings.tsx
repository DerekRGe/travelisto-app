/**
 * Settings → Notifications (roadmap D.16). Two short panels:
 *
 *   Notifications   the switch, and a row saying how many kinds are on, which opens the list (a switch per kind this person can get).
 *                   Quiet hours sit in the note under it. A family member gets only journal posts, so the one switch is everything.
 *   This device     whether notifications arrive here (or by email instead), anything in the way (blocked, not installed, not
 *                   set up yet), and "Send a test". Only when there is something to say.
 *
 * The browser asks for permission only when the switch is turned on. While the settings load the panel says so, and a
 * failed load stays on screen with "Try again" (lib/notify-state.ts): it never just disappears. Without push keys on the
 * server, a platform admin is told which, and everyone else gets one plain line. Nothing for someone signed out or on a read-only trip.
 */
import { ChevronDown } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { t } from "@/i18n";
import { currentSubscription, permission, type PushSupport, pushSupport, saveNotifyPrefs, sendTestNotification, subscribeDevice, unsubscribeDevice } from "@/lib/notify";
import { reloadNotifyState, updateNotifyState, useNotifyState } from "@/lib/notify-state";
import { type PeopleApi, usePeople } from "@/lib/people";
import { toast } from "@/lib/toast";
import type { NotifyKind, NotifyPrefs, NotifyState } from "@/shared/notify";
import { SettingsAction, SettingsGroup, SwitchRow } from "@/components/ui/SettingsGroup";
import { tripReadOnly } from "@/shared/api";

/** The order of the list: what needs an answer first. A family member's list holds only journal posts. */
const ORDER: NotifyKind[] = ["approval", "question", "family-request", "idea-resolved", "booking-deadline", "document", "prep-overdue", "journal-post", "wrap-up"];

/** Who has notification settings at all: someone signed in, on a trip that takes changes. */
export const hasNotificationSettings = (viewer: PeopleApi["viewer"]): boolean => Boolean(viewer && !tripReadOnly(viewer));

const kindsOf = (data: NotifyState) => ORDER.filter((k) => data.kinds.includes(k));
const kindsOn = (data: NotifyState) => kindsOf(data).filter((k) => data.prefs.kinds[k]?.enabled ?? true).length;

/** The Settings list's line for Notifications: "On", "On · 5 of 8", "Off", or what is in the way. Loads the settings like the panel. */
export function useNotificationSummary(): string {
  const { viewer } = usePeople();
  const load = useNotifyState(hasNotificationSettings(viewer));
  const w = t.notify.summary;
  if (load.status === "loading") return w.loading;
  if (load.status === "error") return w.failed;
  const { data } = load;
  if (!data.configured) return w.unavailable;
  if (!data.prefs.enabled) return w.off;
  const all = kindsOf(data).length;
  const on = kindsOn(data);
  return on === all ? w.on : w.some(on, all);
}

export function NotificationSettings() {
  const { viewer } = usePeople();
  const signedIn = hasNotificationSettings(viewer);
  const load = useNotifyState(signedIn);
  if (!signedIn) return null;
  if (load.status === "loading")
    return (
      <SettingsGroup label={t.notify.title}>
        <p role="status" className="flex min-h-14 items-center px-3.5 py-2 text-sm text-ink-2" data-testid="notify-loading">
          {t.notify.loading}
        </p>
      </SettingsGroup>
    );
  if (load.status === "error")
    return (
      <SettingsGroup label={t.notify.title}>
        <div role="alert" className="flex min-h-14 flex-wrap items-center justify-between gap-x-3 gap-y-2 px-3.5 py-2.5 text-sm" data-testid="notify-load-failed">
          <p className="problem min-w-0">{t.notify.loadFailed}</p>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => void reloadNotifyState()}>
            {t.common.retry}
          </button>
        </div>
      </SettingsGroup>
    );
  const data = load.data;
  if (!data.configured) {
    // The server names what it is missing to a platform admin only (worker/notify-routes.ts). Everyone else gets one
    // plain line, with no setting's name and no command, so the place they opened has an answer.
    if (!data.setup_problems?.length)
      return (
        <SettingsGroup label={t.notify.title}>
          <p className="px-3.5 py-3 text-sm text-ink-2" data-testid="notify-unavailable">
            {t.notify.unavailable}
          </p>
        </SettingsGroup>
      );
    return (
      <SettingsGroup label={t.notify.title} footer={data.setup_command ? t.notify.setup.footer(data.setup_command) : undefined}>
        <div className="px-3.5 py-3 text-sm" data-testid="notify-setup">
          <p className="font-medium text-ink">{t.notify.setup.title}</p>
          <ul className="mt-1.5 space-y-0.5 text-ink-2">
            {data.setup_problems.map((p) => {
              const [name, what] = p.split(":");
              return <li key={p}>{what === "missing" ? t.notify.setup.missing(name) : t.notify.setup.malformed(name)}</li>;
            })}
          </ul>
        </div>
      </SettingsGroup>
    );
  }
  return <NotificationControls data={data} />;
}

function NotificationControls({ data }: { data: NotifyState }) {
  const [support] = useState<PushSupport>(() => pushSupport());
  const [perm, setPerm] = useState<NotificationPermission>(() => permission());
  const [endpoint, setEndpoint] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [open, setOpen] = useState(false);
  const listId = useId();

  useEffect(() => {
    let live = true;
    currentSubscription().then(
      (s) => live && setEndpoint(s?.endpoint ?? null),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, []);

  const prefs = data.prefs;
  const pushHere = support === "supported" && perm !== "denied";
  // This device is subscribed and the server still has it (a dead one is removed there).
  const here = Boolean(endpoint && data.subscriptions.some((s) => s.endpoint === endpoint));
  const emailHere = !pushHere && data.email_fallback;
  const setPrefs = (p: NotifyPrefs) => updateNotifyState((d) => ({ ...d, prefs: p }));

  async function connectHere(): Promise<boolean> {
    const result = await subscribeDevice(data.public_key!);
    setPerm(result);
    if (result !== "granted") {
      toast(result === "denied" ? t.notify.blocked : t.notify.notAllowed);
      return false;
    }
    const sub = await currentSubscription();
    setEndpoint(sub?.endpoint ?? null);
    await reloadNotifyState();
    return true;
  }

  async function master(on: boolean) {
    setBusy(true);
    try {
      if (on && pushHere && !(await connectHere())) return;
      setPrefs(await saveNotifyPrefs({ enabled: on }));
      if (!on) {
        await unsubscribeDevice();
        setEndpoint(null);
      }
    } catch {
      toast.error(t.notify.saveFailed);
    } finally {
      setBusy(false);
    }
  }

  async function kind(k: NotifyKind, on: boolean) {
    setBusy(true);
    try {
      setPrefs(await saveNotifyPrefs({ kinds: { [k]: { enabled: on, channel: prefs.kinds[k]?.channel ?? "auto" } } }));
    } catch {
      toast.error(t.notify.saveFailed);
    } finally {
      setBusy(false);
    }
  }

  async function test() {
    setTesting(true);
    try {
      const { sent } = await sendTestNotification();
      if (sent === "push") toast.success(t.notify.testSent);
      else if (sent === "email") toast.success(t.notify.testEmailed);
      else toast.error(t.notify.testFailed);
    } catch {
      toast.error(t.notify.testFailed);
    } finally {
      setTesting(false);
    }
  }

  const canTurnOn = pushHere || data.email_fallback;
  const kinds = kindsOf(data);
  const on = kindsOn(data);
  // One kind (family: journal posts) needs no list: the switch above is that kind.
  const choose = kinds.length > 1;
  const canTest = here || emailHere;
  // The list stays hidden until the row is opened, so a kind's switch is never in the page before then.
  const listed = prefs.enabled && choose && open;
  // What stands between this device and a notification, in words to act on.
  const inTheWay = support === "unsupported" ? t.notify.unsupported : support === "supported" && perm === "denied" ? t.notify.blocked : null;
  const NOTE = "px-3.5 py-3 text-sm text-ink-2";
  const deviceRows = [
    prefs.enabled && pushHere && here && (
      <p key="on" className={NOTE} data-testid="notify-device-on">
        {t.notify.deviceOn}
      </p>
    ),
    prefs.enabled && pushHere && !here && (
      <div key="connect" className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-3.5 py-2.5 text-sm text-ink-2">
        <span className="min-w-0">{t.notify.thisDevice}</span>
        <button type="button" className="btn btn-secondary btn-sm min-h-11" disabled={busy} onClick={() => void connectHere().catch(() => toast.error(t.notify.saveFailed))}>
          {t.notify.turnOnHere}
        </button>
      </div>
    ),
    inTheWay && (
      <p key="way" className={NOTE}>
        {inTheWay}
      </p>
    ),
    support === "needs-install" && (
      <div key="install" className={NOTE}>
        <p className="font-medium text-ink">{t.notify.installTitle}</p>
        <ol className="mt-1.5 list-decimal space-y-0.5 pl-4">
          {t.notify.installSteps.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ol>
      </div>
    ),
    prefs.enabled && canTest && (
      <SettingsAction key="test" disabled={testing} onClick={() => void test()}>
        {testing ? t.notify.sendingTest : t.notify.sendTest}
      </SettingsAction>
    ),
  ].filter(Boolean);
  return (
    <>
      <SettingsGroup label={t.notify.title} footer={prefs.enabled ? t.notify.quietHours : undefined}>
        <SwitchRow label={t.notify.master} hint={emailHere && prefs.enabled ? t.notify.masterHintEmail : undefined} checked={prefs.enabled} disabled={busy || (!prefs.enabled && !canTurnOn)} onChange={(v) => void master(v)} />
        {prefs.enabled && choose && (
          <SettingsAction aria-expanded={open} aria-controls={listId} onClick={() => setOpen((x) => !x)}>
            <span>{t.notify.choose}</span>
            <span className="flex shrink-0 items-center gap-1 font-normal text-ink-2">
              {on === kinds.length ? t.notify.all : t.notify.some(on, kinds.length)}
              <ChevronDown size={16} className={open ? "rotate-180" : undefined} aria-hidden />
            </span>
          </SettingsAction>
        )}
        {listed && (
          <div id={listId} role="group" aria-label={t.notify.choose} className="divide-y divide-line">
            {kinds.map((k) => (
              <SwitchRow key={k} sub label={t.notify.kinds[k]} checked={prefs.kinds[k]?.enabled ?? true} disabled={busy} onChange={(v) => void kind(k, v)} />
            ))}
          </div>
        )}
      </SettingsGroup>
      {deviceRows.length > 0 && <SettingsGroup title={t.notify.device}>{deviceRows}</SettingsGroup>}
    </>
  );
}
