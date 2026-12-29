/**
 * Settings → Help & account (roadmap D.16): the ways out of this trip (every trip on Travelisto, roadmap U.3; the help page
 * and "Send feedback", roadmap U.6, U.7), then Sign out, then the version this app is (roadmap O.13).
 */
import { ArrowUpRight, LogOut } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useAllTripsHref, useHelpHref } from "@/components/AllTripsLink";
import { useFeedback } from "@/components/FeedbackHost";
import { SETTINGS_LINK_ROW, SettingsAction, SettingsGroup } from "@/components/ui/SettingsGroup";
import { t } from "@/i18n";
import { useConfirmFocus } from "@/lib/confirm-focus";
import { unsentJournalCount } from "@/lib/journal";
import { usePeople } from "@/lib/people";
import { RELEASE_VERSION } from "@/shared/release";

export function AccountSettings() {
  return (
    <>
      <ElsewhereGroup />
      <SignOutRow />
      <p className="px-1.5 text-meta text-ink-2" data-testid="app-version">
        {t.settings.version(RELEASE_VERSION)}
      </p>
    </>
  );
}

/** A group of link rows. Nothing when there is no row to show. */
function ElsewhereGroup() {
  const portal = useAllTripsHref();
  const help = useHelpHref();
  const feedback = useFeedback();
  if (!portal) return null;
  return (
    <SettingsGroup>
      {help && (
        <a href={help} className={SETTINGS_LINK_ROW}>
          <span className="min-w-0 flex-1 font-medium text-ink">{t.portalHelp.title}</span>
          <ArrowUpRight size={16} className="shrink-0 text-ink-3" aria-hidden />
        </a>
      )}
      {feedback && (
        <SettingsAction onClick={() => feedback(true)} className="justify-start!">
          <span className="min-w-0 flex-1 text-left font-medium text-ink">{t.feedback.entry}</span>
          {/* A keyboard shortcut means nothing on a touch screen: shown only with a fine pointer (roadmap D.14, O-F27). */}
          <span className="hidden text-xs text-ink-3 pointer-fine:inline" data-testid="feedback-shortcut">
            {t.feedback.shortcutKeys}
          </span>
        </SettingsAction>
      )}
      <a href={portal} className={SETTINGS_LINK_ROW}>
        <span className="min-w-0 flex-1 font-medium text-ink">{t.shell.allTrips}</span>
        <ArrowUpRight size={16} className="shrink-0 text-ink-3" aria-hidden />
      </a>
    </SettingsGroup>
  );
}

/**
 * Sign out, with one confirming step that says what this phone forgets. Then the Worker ends the session
 * (the one cookie every trip address shares) and the sign-in page opens.
 */
function SignOutRow() {
  const people = usePeople();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const { triggerRef, keepRef } = useConfirmFocus(confirm);
  // Signing out deletes this account's unsent journal posts, so the confirming step says how many.
  const [unsent, setUnsent] = useState(0);
  const email = people.viewer?.email;
  useEffect(() => {
    if (confirm && email) void unsentJournalCount(email).then(setUnsent, () => setUnsent(0));
  }, [confirm, email]);
  // The confirming step is taller than the row it replaces: bring it into view.
  const askRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (confirm) askRef.current?.scrollIntoView({ block: "nearest" });
  }, [confirm]);
  if (people.connection === "signed-out") return null;
  if (!confirm)
    return (
      <SettingsGroup>
        <SettingsAction ref={triggerRef} onClick={() => setConfirm(true)} className="justify-start! gap-2.5 text-ink-2!">
          <LogOut size={18} aria-hidden />
          {t.shell.signOut}
        </SettingsAction>
      </SettingsGroup>
    );
  return (
    <SettingsGroup>
      <div ref={askRef} role="group" aria-label={t.shell.signOut} className="grid gap-2.5 p-3.5 text-sm">
        <p className="text-ink-2">{people.isTraveler ? t.shell.signOutTraveler : t.shell.signOutFamily}</p>
        {unsent > 0 && <p className="font-medium text-ink">{t.shell.signOutUnsentPosts(unsent)}</p>}
        <div className="flex gap-2">
          <button ref={keepRef} type="button" className="btn btn-secondary btn-sm" onClick={() => setConfirm(false)} disabled={busy}>
            {t.common.cancel}
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void people.signOut();
            }}
          >
            {busy ? t.shell.signingOut : t.shell.signOut}
          </button>
        </div>
      </div>
    </SettingsGroup>
  );
}
