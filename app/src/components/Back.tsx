/**
 * The one Back link. Where it goes comes from the route table and nav config (app/nav.ts `backFor`): a city back
 * to Destinations, a guide back to its group's page, a Prepare list back to Prepare, a hub tile's page back to its
 * hub, a day back to the days (roadmap U.3). It names a page the person can see at their width: never More on a laptop,
 * whose sidebar has no More (roadmap D.10). The shell renders it above every page;
 * a page that needs it in its own bar or column (the day's sticky bar, a Prepare topic) renders <Back inPage /> there
 * and the shell leaves it out.
 */
import { ArrowLeft } from "lucide-react";
import { useSyncExternalStore } from "react";
import { Link, useLocation } from "react-router";
import { backFor, type Back as BackTarget } from "@/app/nav";
import { LG_UP } from "@/lib/breakpoints";
import { useContent } from "@/lib/content";
import { useOptionalPeople } from "@/lib/people";
import { useNavMode } from "@/lib/nav-phase";
import { settingsOrigin } from "@/lib/settings-origin";

/** The shell's laptop layout (the sidebar, no tab bar) starts where Shell.tsx's `lg:` does (lib/breakpoints). */
const WIDE = LG_UP;
const media = () => (typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia(WIDE) : null);

/** True while the sidebar shows instead of the tab bar. */
export function useWide(): boolean {
  return useSyncExternalStore(
    (cb) => {
      const m = media();
      m?.addEventListener("change", cb);
      return () => m?.removeEventListener("change", cb);
    },
    () => media()?.matches ?? false,
    () => false,
  );
}

/** Where Back goes from the current page, or null when there's nowhere above it. */
export function useBack(): BackTarget | null {
  const { pathname } = useLocation();
  const isFamily = useOptionalPeople()?.isFamily ?? false;
  const mode = useNavMode();
  const wide = useWide();
  const page = useContent().data?.pages.find((p) => `/${p.slug}` === pathname);
  return backFor(pathname, { isFamily, mode, page, wide, origin: settingsOrigin() });
}

const LINK = "mb-1 -ml-1 inline-flex min-h-11 items-center gap-1.5 px-1 text-sm text-ink-3 transition-colors hover:text-ink";

export function Back({
  inPage,
  className,
  labelClassName,
  ariaLabel,
  state,
}: {
  /** Rendered by the page itself (only shows where the route table says the page places it). */
  inPage?: boolean;
  /** Replaces the plain link style (e.g. a button in a sticky bar). */
  className?: string;
  labelClassName?: string;
  ariaLabel?: string;
  /** Router state for the target (e.g. which day to scroll to). */
  state?: unknown;
}) {
  const back = useBack();
  if (!back || !!back.inPage !== !!inPage) return null;
  return (
    <Link to={back.to} state={state ?? (back.restore ? { restored: true } : undefined)} aria-label={ariaLabel} className={className ?? LINK}>
      <ArrowLeft size={16} aria-hidden />
      <span className={labelClassName}>{back.label}</span>
    </Link>
  );
}
