/**
 * The way out of a trip to every trip of the account: Travelisto's trips page (roadmap U.3). Its address is the portal's, which the
 * Worker gives in /api/me from the engine's settings (PORTAL_HOST), never one written into the app; with none set, there is no link.
 * In the sidebar above the trip's name, on the phone's More page and on the Settings page. Followers get it too.
 */
import { ArrowLeft } from "lucide-react";
import { useSyncExternalStore } from "react";
import { t } from "@/i18n";
import { devState, onDevState, portalHandoff } from "@/lib/dev-tools";
import { useOptionalPeople } from "@/lib/people";

/** The Back link's look (components/Back.tsx): the portal is above the trip. */
const LINK = "-ml-1 inline-flex min-h-11 items-center gap-1.5 px-1 text-sm text-ink-3 transition-colors hover:text-ink";

/** The portal's address, as the Worker gave it. */
const usePortalUrl = (): string | null => useOptionalPeople()?.viewer?.portal_url ?? null;

/** Where the bar's account choice is, so a link to the portal can carry it (lib/dev-tools.ts `portalHandoff`); null on a deployed app. */
const useDev = () => useSyncExternalStore(onDevState, devState, () => null);

export function useAllTripsHref(): string | null {
  const portal = usePortalUrl();
  const dev = useDev();
  return portal ? portalHandoff(portal, "/", dev) : null;
}

export function AllTripsLink({ className }: { className?: string }) {
  const href = useAllTripsHref();
  if (!href) return null;
  return (
    <a href={href} className={className ?? LINK}>
      <ArrowLeft size={16} aria-hidden />
      {t.shell.allTrips}
    </a>
  );
}

/**
 * The help page (roadmap U.6): one page on the portal's address for the portal and every trip, so it is that address plus /help.
 * Null where the engine has no portal address (no link then, as for All trips).
 */
export function useHelpHref(): string | null {
  const portal = usePortalUrl();
  const dev = useDev();
  if (!portal) return null;
  try {
    return portalHandoff(portal, "/help", dev);
  } catch {
    return null;
  }
}
