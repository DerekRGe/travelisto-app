/**
 * App shell: desktop sidebar (lg+), mobile top bar + bottom tab bar, search
 * palette, toasts, offline banner, scroll restoration, #hash scrolling and the
 * page enter transition. Feature pages render inside <Outlet/>.
 * Interface text comes from t.shell (labels in app/nav.ts are looked up at render time);
 * motion follows the OS reduced-motion setting via MotionConfig.
 */
import { HEADER_SLOT } from "@/lib/header-slot";
import { useSwitch } from "@/lib/switches";
import { useDeviceOnline } from "@/lib/device-online";
import { setViewingAsFamily, viewingAsFamily } from "@/lib/view-as";
import clsx from "clsx";
import { LazyMotion, m, MotionConfig } from "motion/react";
import { useMotionForced, useReducedMotion } from "@/lib/reduce-motion";
import { ArrowUpRight, ChevronRight, CircleHelp, CircleUser, ClipboardPen, Eye, Search, Settings, WifiOff } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
// The connection line (OfflineBanner) only.
import { CloudOff, LogIn } from "lucide-react";
import { Link, Outlet, ScrollRestoration, useBlocker, useLocation, type BlockerFunction } from "react-router";
import { AllTripsLink, useAllTripsHref, useHelpHref } from "@/components/AllTripsLink";
import { FeedbackProvider, useFeedback } from "@/components/FeedbackHost";
import { Avatar } from "@/components/Avatar";
import { Back, useWide } from "@/components/Back";
import { backShouldCloseSheet, closeTopSheet } from "@/components/Dialog";
import { CaptureButton } from "@/components/capture/CaptureButton";
import { BrandMark } from "@/components/Motif";
import { openSearch, SearchPalette } from "@/components/SearchPalette";
import { CountBadge, usePendingApprovals } from "@/components/collab/NavBadge";
import { Toaster } from "@/components/Toaster";
import { DevFrameHost } from "@/components/DevBar";
import { QuickAddDialogHost } from "@/components/explore/QuickAdd";
import { SpendDialogHost } from "@/components/spend/QuickSpendDialog";
import { PayDialogHost } from "@/components/bookings/PayDueDialog";
import { JournalActivityBadge } from "@/components/journal/JournalActivityBadge";
import { JournalComposerHost } from "@/components/journal/JournalComposerHost";
import { useContent } from "@/lib/content";
import { timeAgo } from "@/lib/dates";
import { useJournalSender } from "@/lib/journal";
import { useSoftKeyboard } from "@/lib/keyboard";
import { usePeople } from "@/lib/people";
import { useNavMode } from "@/lib/nav-phase";
import { noteLocation } from "@/lib/settings-origin";
import { noteDue, readStage, stageOf, writeStage } from "@/lib/stage-note";
import { toast } from "@/lib/toast";
import { t, useLang } from "@/i18n";
import { EXPLORE_ITEM, type NavItem, navLayoutFor, PAST_HUB, SETTINGS, sectionFor, settingsSectionOf, sidebarActive, stageTabs, tabFor, tabsFor, TRIP_HUB, TRIP_ITEM } from "./nav";
import { hashId as readHashId } from "@/shared/safe-decode";
import { scrollBehavior } from "@/lib/motion";
import { whenPresent } from "@/lib/when-present";
import { useShowAddButton } from "@/lib/add-button";
import { useNotFoundShown } from "@/lib/not-found";
import { tripReadOnly } from "@/shared/api";
import { iconOnly } from "@/components/ui/iconOnly";


/**
 * Pages where the floating Add button would only get in the way: they are themselves a capture or wrap-up step, or
 * (Spend) keep their own Add in the same spot.
 */
// Look and Trip profile keep their own Save in a bar at the bottom of the screen (roadmap D.13): the floating Add would sit on it.
const NO_ADD_BUTTON = ["/share", "/wrap-up", "/spend", "/look", "/profile"];
/** A document in the reader: on a phone it is a full-screen page with its own two bars, so the app's header and tab bar are not drawn (F.2 reader.md). */
const READER = /^\/documents\/[^/]+$/;

// The animation engine loads in its own chunk after first paint; until then things just appear.
const loadMotionFeatures = () => import("@/lib/motion-features").then((mod) => mod.default);
/** The app, inside the local preview's bar and device frame (components/DevBar.tsx), which are nothing on a deployed app. */
export function Shell() {
  return (
    <DevFrameHost>
      <AppShell />
    </DevFrameHost>
  );
}

function AppShell() {
  const forced = useMotionForced();
  const location = useLocation();
  const { data } = useContent();
  const page = data?.pages.find((p) => `/${p.slug}` === location.pathname);
  const section = sectionFor(location.pathname, page?.section);
  // The itinerary list sits beside its route map: on a large screen it uses the width, with narrow side margins.
  const wide = location.pathname === "/itinerary";
  useHashScroll();
  useRouteFocus();
  const { isFamily } = usePeople();
  const mode = useNavMode();
  // Where Settings' Back returns to: the last page outside it (lib/settings-origin.ts).
  useEffect(() => noteLocation(location), [location]);
  // The not-found page belongs to no section: no tab is lit while it shows (roadmap D.5).
  const lost = useNotFoundShown();
  const showAdd = useShowAddButton();
  // On a laptop Settings is one page whose panel changes (roadmap D.16): it must not be drawn afresh, list and all, for each panel.
  const pageKey = useWide() && settingsSectionOf(location.pathname) ? SETTINGS : location.pathname;
  useBackClosesSheet();
  useSoftKeyboard();
  // On <html>, not on a page: dialogs, menus and toasts are drawn at the end of <body> and wear the same buttons (src/index.css).
  const clear = useSwitch("clear-pages");
  useEffect(() => {
    document.documentElement.toggleAttribute("data-clear-pages", clear);
    return () => document.documentElement.removeAttribute("data-clear-pages");
  }, [clear]);

  return (
    <FeedbackProvider>
    <LazyMotion features={loadMotionFeatures} strict>
      <MotionConfig reducedMotion={forced ? "always" : "user"}>
        <div className="min-h-dvh overflow-x-clip lg:pl-(--sidebar-w)">
          <a href="#main-content" className="skip-link">{t.shell.skipToContent}</a>
          <Sidebar active={lost ? null : sidebarActive(location.pathname, section, isFamily, mode)} />
          {!READER.test(location.pathname) && <MobileHeader add={showAdd && !NO_ADD_BUTTON.some((p) => location.pathname.startsWith(p))} />}
          <main id="main-content" tabIndex={-1} className={clsx("mx-auto w-full px-4 pt-4 pb-[calc(var(--tabbar-h)+env(safe-area-inset-bottom)+32px)] sm:px-6 lg:pt-10", wide ? "max-w-[112rem] lg:px-6 lg:pb-6" : "max-w-5xl lg:px-10 lg:pb-16")}>
            {/* Always mounted, so a change of connection is announced. */}
            <div role="status">
              <OfflineBanner />
            </div>
            <ViewAsFamilyBanner />
            {location.pathname === "/" && <StageNote />}
            <div key={pageKey} className="page-enter">
              <Back />
              <Outlet />
            </div>
          </main>
          {!READER.test(location.pathname) && <TabBar active={lost ? "" : tabFor(location.pathname, section, isFamily, mode)} />}
          <SearchPalette />
          <Toaster />
          <SpendDialogHost />
          <QuickAddDialogHost />
          <PayDialogHost />
          <JournalBackgroundSend />
          <JournalComposerHost />
          {/* Per URL with its filters, so a list never gets the scroll position of a differently filtered one. */}
          <ScrollRestoration getKey={(l) => l.pathname + l.search} />
        </div>
      </MotionConfig>
    </LazyMotion>
    </FeedbackProvider>
  );
}

// ------------------------------------------------------------------ desktop
/** One look for every sidebar row: a page, a hub, Settings, Help and Feedback. 40px tall, icon and word. */
const ROW = "relative flex h-10 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-sm transition-colors duration-(--motion-fast)";
const rowTone = (on: boolean) => (on ? "font-semibold text-accent" : "text-ink-2 hover:bg-sunken hover:text-ink");

/**
 * The laptop sidebar (app/nav.ts navLayoutFor): Home and Days, the phase's two shortcuts, then the hubs as rows of their
 * own, and Settings, Help and Feedback in words at its foot. Where it is taller than the screen (large text), the whole
 * sidebar scrolls, foot included (roadmap D.18). Short enough for a 1280 by 720 screen in every phase
 * (e2e/routes.spec.ts). `active` is the row to light (sidebarActive): a page under a hub lights the hub.
 */
export function Sidebar({ active }: { active: string | null }) {
  const reduce = useReducedMotion();
  const pending = usePendingApprovals();
  const { isFamily } = usePeople();
  const mode = useNavMode();
  const { pathname } = useLocation();
  const allTrips = useAllTripsHref();
  const layout = navLayoutFor(isFamily, mode);
  const shown = new Set(layout.flatMap((g) => g.items.map((i) => i.to)));
  // A count sits on the row that leads to its page: Approvals is under Trip, and under Past planning once the trip is over.
  const approvalsRow = mode === "after" ? PAST_HUB : TRIP_HUB;
  const journalRow = shown.has("/journal") ? "/journal" : TRIP_HUB;
  const row = (item: NavItem, hub: boolean) => {
    const on = active === item.to;
    return (
      <li key={item.to}>
        <Link to={item.to} aria-current={on ? (pathname === item.to ? "page" : "true") : undefined} className={clsx(ROW, rowTone(on))}>
          {on && <m.span layoutId="sidebar-active" className="absolute inset-0 rounded-lg bg-accent-soft" transition={reduce ? { duration: 0 } : { type: "spring", duration: 0.35, bounce: 0.15 }} />}
          <item.icon size={18} strokeWidth={on ? 2.2 : 1.8} className="relative shrink-0" aria-hidden />
          <span className="relative min-w-0 flex-1 truncate">{item.label}</span>
          {item.to === approvalsRow && <CountBadge n={pending} className="relative" />}
          {item.to === journalRow && <JournalActivityBadge className="relative" />}
          {/* A hub opens a page that lists what is in it: the chevron says so. */}
          {hub && <ChevronRight size={14} className={clsx("relative shrink-0", on ? "text-accent" : "text-ink-3")} aria-hidden />}
        </Link>
      </li>
    );
  };
  return (
    <aside aria-label={t.shell.sidebar} className="fixed top-[var(--dev-bar-h,0px)] bottom-0 left-0 z-30 hidden w-(--sidebar-w) flex-col overflow-y-auto overscroll-contain border-r border-line bg-paper lg:flex">
      <div className={clsx("px-5 pb-4", allTrips ? "pt-2" : "pt-6")}>
        {/* Out of this trip, to every trip on Travelisto (roadmap U.3). */}
        <AllTripsLink />
        <Brand sub />
      </div>
      <div className="px-4">
        <button onClick={openSearch} className="press flex h-10 w-full items-center gap-2 rounded-xl border border-line bg-card px-3 text-sm text-ink-3 transition-colors hover:border-line-strong">
          <Search size={16} />
          <span className="flex-1 text-left">{t.common.search}</span>
          <kbd className="rounded border border-line px-1.5 font-sans text-xs">⌘K</kbd>
        </button>
      </div>
      <div className="px-4">
        <CaptureButton variant="sidebar" />
      </div>
      <nav className="mt-3 flex-1 px-3 pb-3" aria-label={t.shell.mainNav}>
        {layout.map((g) => (
          <ul key={g.key} className="mt-2 border-t border-line pt-2 first:mt-0 first:border-t-0 first:pt-0">
            {g.items.map((item) => row(item, g.key === "hubs"))}
          </ul>
        ))}
      </nav>
      <SidebarFoot settingsOn={active === SETTINGS} />
    </aside>
  );
}

/**
 * The sidebar's foot: Help, Feedback and Settings, each in words (decided 2026-12-07; they were a gear beside a name, a speech
 * bubble and a sun). Help is the guide on the portal; Feedback is the form about the app itself, never the trip's Ideas.
 * Appearance is in Settings, Display & language.
 */
function SidebarFoot({ settingsOn }: { settingsOn: boolean }) {
  const people = usePeople();
  const help = useHelpHref();
  const feedback = useFeedback();
  const name = people.isFamily ? people.viewer?.name : people.me?.name;
  return (
    <div className="border-t border-line px-3 py-2">
      <FamilyPill />
      {!name && (
        <p className="flex items-center gap-1.5 px-2.5 py-1 text-xs text-ink-3">
          <WifiOff size={14} aria-hidden /> {people.connection === "loading" ? t.shell.connecting : t.shell.readOnly}
        </p>
      )}
      <ul>
        {help && (
          <li>
            <a href={help} className={clsx(ROW, rowTone(false))}>
              <CircleHelp size={18} strokeWidth={1.8} className="shrink-0" aria-hidden />
              <span className="min-w-0 flex-1 truncate">{t.shell.help}</span>
              <ArrowUpRight size={14} className="shrink-0 text-ink-3" aria-hidden />
            </a>
          </li>
        )}
        {feedback && (
          <li>
            <button type="button" onClick={() => feedback(true)} className={clsx(ROW, rowTone(false))} title={`${t.shell.feedbackHint} (${t.feedback.shortcutKeys})`}>
              <ClipboardPen size={18} strokeWidth={1.8} className="shrink-0" aria-hidden />
              <span className="min-w-0 flex-1 truncate">{t.shell.feedback}</span>
            </button>
          </li>
        )}
        <li>
          <Link to={SETTINGS} aria-current={settingsOn ? "true" : undefined} className={clsx(ROW, rowTone(settingsOn), settingsOn && "bg-accent-soft")}>
            <Settings size={18} strokeWidth={settingsOn ? 2.2 : 1.8} className="shrink-0" aria-hidden />
            <span className="min-w-0 flex-1 truncate">{t.shell.settings}</span>
            {/* Whose settings: the person, beside the word. */}
            {name && (
              <span className="flex min-w-0 max-w-[45%] items-center gap-1.5 text-xs font-normal text-ink-3">
                <span className="truncate">{name}</span>
                <Avatar name={name} size={22} decorative />
              </span>
            )}
          </Link>
        </li>
      </ul>
    </div>
  );
}

function Brand({ sub }: { sub?: boolean }) {
  return (
    <Link to="/" className="flex min-h-11 min-w-0 items-center gap-2.5">
      <BrandMark size={sub ? 30 : 26} className="shrink-0" />
      <span className="min-w-0 leading-none [overflow-wrap:break-word]">
        <span className="block font-display text-xl font-medium tracking-tight">{t.shell.brand}</span>
        {sub && <span className="mt-1 block text-xs text-ink-3">{t.shell.brandDates}</span>}
      </span>
    </Link>
  );
}

/** A follower's "Following this trip", on its own line above the sidebar's foot. */
function FamilyPill() {
  const { isFamily, viewer } = usePeople();
  if (!isFamily || !viewer) return null;
  return <p className="mb-1.5 ml-2.5 w-fit rounded-full border border-line bg-sunken px-2 py-px text-xs font-semibold text-ink-3">{t.shell.familyReadOnly}</p>;
}

/** Delivers waiting journal posts from any screen, so reopening the app on Home sends them. Travelers only; never family or a preview. */
function JournalBackgroundSend() {
  const { viewer, isFamily, accountGeneration, connection, refresh } = usePeople();
  useJournalSender({ owner: viewer?.email, role: viewer?.role, generation: accountGeneration, canPost: !isFamily && !tripReadOnly(viewer), confirmed: connection === "online", onOwnerMismatch: refresh });
  return null;
}

/** Stays on every page during the preview, so it can't be mistaken for the real view. */
function ViewAsFamilyBanner() {
  if (!viewingAsFamily()) return null;
  return (
    <div className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-line-strong bg-sunken px-3 py-2 text-sm font-medium text-ink">
      <span>{t.settings.viewingAsFamily}</span>
      <button type="button" className="btn btn-ghost shrink-0" onClick={() => setViewingAsFamily(false)}>
        {t.settings.backToMyView}
      </button>
    </div>
  );
}

/** Long enough to read two sentences; it waits while it is touched, hovered or focused. */
const STAGE_NOTE_MS = 12_000;

/**
 * Said once on Home when the phase has moved the two middle tabs (lib/stage-note.ts): what is up front now and where the rest is. A tip,
 * not something to do, so it floats over the page as a toast and moves nothing (decided 2026-12-30). Travelers only; a follower's tabs
 * do not move.
 */
export function StageNote() {
  const mode = useNavMode();
  const { isFamily, isTraveler } = usePeople();
  const wide = useWide();
  // The phase is only sure once the plan has loaded: a flight home after the last day keeps the trip going (lib/phase.ts).
  const ready = !!useContent().data && isTraveler && !isFamily;
  const now = stageOf(mode);
  useEffect(() => {
    if (!ready) return;
    const seen = readStage();
    if (seen === now) return;
    writeStage(now);
    // A first visit, or back before the trip: nothing to say, only what this device has seen to remember.
    if (!noteDue(seen, now)) return;
    const [a, b] = stageTabs(mode).map((x) => x.label);
    const w = t.shell.stageNote;
    toast({
      message: `${now === "trip" ? w.trip(a, b) : w.after(a, b)} ${wide ? w.restWide(TRIP_ITEM.label, EXPLORE_ITEM.label) : w.restPhone(t.shell.more.title)}`,
      duration: STAGE_NOTE_MS,
      action: { label: w.dismiss, onClick: () => {} },
    });
  }, [ready, mode, now, wide]);
  return null;
}

// ------------------------------------------------------------------ mobile
/** A round icon button in the phone header: 44px whatever the text size, as its icon is (roadmap D.18), so the trip's name keeps the room. */
const HEADER_ICON = "btn btn-ghost size-[44px] min-h-0 shrink-0 rounded-full p-0";

/**
 * The phone header's row is 56px, taller when a trip's name in large text takes two lines. Its height is `--header-row` on
 * <html>, which the pages' sticky bars sit under (`top-[calc(var(--header-row,3.5rem)+…)]`).
 */
function useHeaderRowHeight() {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const root = document.documentElement;
    const set = () => (el.offsetHeight ? root.style.setProperty("--header-row", `${el.offsetHeight}px`) : root.style.removeProperty("--header-row"));
    set();
    const ro = new ResizeObserver(set);
    ro.observe(el);
    return () => {
      ro.disconnect();
      root.style.removeProperty("--header-row");
    };
  }, []);
  return ref;
}

/**
 * Phone header: brand, the Add button (travelers), Search, and the way to Settings. A traveler's is their avatar (Settings is
 * also a named row in More); a follower has no More, so theirs says "Settings" in words, and Help, Feedback and All trips are
 * rows there (Help & account).
 */
export function MobileHeader({ add }: { add: boolean }) {
  const { pathname } = useLocation();
  const people = usePeople();
  const name = people.me?.name ?? people.viewer?.name;
  const row = useHeaderRowHeight();
  return (
    <header className="sticky top-[var(--dev-bar-h,0px)] z-30 border-b border-line/70 bg-paper/85 pt-[env(safe-area-inset-top)] backdrop-blur-md lg:hidden">
      {/* At least 56px. Where large text leaves the name no room beside the buttons they drop under it, and the name wraps between words, never inside one: the bar grows to hold both (roadmap D.18; DESIGN.md, Text size). */}
      <div ref={row} className="flex min-h-14 flex-wrap items-center gap-x-1 pr-1.5 pl-4">
        <Brand />
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          {add ? <CaptureButton key={pathname} variant="header" /> : <span id={HEADER_SLOT} className="contents" />}
          <button onClick={openSearch} className={HEADER_ICON} aria-label={t.common.search} title={t.common.search} {...iconOnly("search")}>
            <Search size={20} aria-hidden />
          </button>
          {people.isFamily ? (
            <Link to={SETTINGS} className="btn btn-ghost h-11 shrink-0 gap-1.5 rounded-full px-3 text-sm">
              <Settings size={18} aria-hidden />
              {t.shell.settings}
            </Link>
          ) : (
            <Link to={SETTINGS} className={HEADER_ICON} aria-label={t.shell.settings} title={t.shell.settings} {...iconOnly("account")}>
              {name ? <Avatar name={name} size={30} decorative /> : <CircleUser size={20} aria-hidden />}
            </Link>
          )}
        </div>
      </div>
    </header>
  );
}

/**
 * The phone tab bar. Tabs share the width but never get narrower than their label (flex, min-width: max-content),
 * so a long word like "Preparativos" takes the room a short one ("Días") doesn't need, and nothing is clipped at
 * 320px. A multi-word label may wrap to two lines. With large text on a narrow phone a long word breaks inside its own
 * tab instead (`.tabbar-list` in index.css). The active marker is measured from the active tab.
 */
export function TabBar({ active }: { active: string }) {
  const reduce = useReducedMotion();
  const pending = usePendingApprovals();
  const mode = useNavMode();
  const { lang } = useLang();
  const tabs = tabsFor(usePeople().isFamily, mode);
  const at = tabs.findIndex((tab) => tab.key === active);
  const list = useRef<HTMLUListElement>(null);
  const [mark, setMark] = useState<{ x: number; w: number } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure when the tabs, the active one or the language change
  useLayoutEffect(() => {
    const ul = list.current;
    if (!ul) return;
    const measure = () => {
      const li = at >= 0 ? ul.querySelectorAll<HTMLElement>(":scope > li")[at] : undefined;
      setMark(li ? { x: li.offsetLeft, w: li.offsetWidth } : null);
    };
    measure();
    // Labels change width when fonts load or the language changes: watch each tab, not just the bar.
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    ro?.observe(ul);
    for (const li of ul.querySelectorAll(":scope > li")) ro?.observe(li);
    return () => ro?.disconnect();
  }, [at, tabs.length, mode, lang]);
  return (
    <nav
      aria-label={t.shell.sectionsNav}
      className="tabbar fixed inset-x-0 bottom-0 z-30 border-t border-line bg-paper/90 pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] backdrop-blur-md lg:hidden"
    >
      <ul ref={list} className="tabbar-list relative mx-auto flex h-[var(--tabbar-h)] max-w-lg gap-[4px] px-[8px]" style={{ "--tabs": tabs.length } as React.CSSProperties}>
        {mark && (
          <m.span
            aria-hidden
            className="pointer-events-none absolute top-0 left-0 flex justify-center"
            initial={false}
            animate={{ x: mark.x, width: mark.w }}
            transition={reduce ? { duration: 0 } : { type: "spring", duration: 0.4, bounce: 0.2 }}
          >
            <span className="h-[3px] w-8 rounded-b-full bg-accent" />
          </m.span>
        )}
        {tabs.map((tab) => {
          const on = tab.key === active;
          return (
            <li key={tab.to} className="flex-1">
              <Link
                to={tab.to}
                aria-current={on ? "page" : undefined}
                className={clsx("press relative flex h-full min-w-[44px] flex-col items-center justify-center gap-0.5 px-[4px]", on ? "text-accent" : "text-ink-3")}
              >
                <tab.icon size={24} strokeWidth={1.8} className="shrink-0" aria-hidden />
                {/* Answers waiting for this person: Approvals is reached from More in every phase. */}
                {tab.key === "more" && <CountBadge n={pending} className="absolute top-1.5 left-1/2 ml-2" />}
                {tab.key === "journal" && <JournalActivityBadge className="absolute top-1.5 left-1/2 ml-2" />}
                {/* Never truncated: the tab is at least as wide as its longest word, or with large text the word breaks inside it. */}
                <span className="tab-label text-center font-medium">{tab.label}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

// ------------------------------------------------------------------ status
// Whether this device has a network at all: lib/device-online.ts.

/**
 * The connection line (E2), steady and quiet, in three distinct states: offline (no network), showing saved data
 * (a network but no server: weak signal, a blocked route), and "sign in again" (the session ran out). Each
 * says how many changes are waiting on this phone. Nothing while online; changes never wait on it (write-queue.ts).
 */
export function OfflineBanner() {
  const people = usePeople();
  const deviceOnline = useDeviceOnline();
  const parkedLine = (
    <>
      {people.parkedWrites.length > 0 ? <ParkedLine /> : null}
      {people.needsUpdateWrites.length > 0 ? (
        <div data-state="needs-update" className="mb-4 flex flex-wrap items-center gap-x-2 rounded-xl bg-highlight-soft py-1 pr-1 pl-3.5 text-meta text-ink-2">
          <CloudOff size={16} className="shrink-0 text-highlight" aria-hidden />
          <span className="min-w-0 flex-1 py-1">{t.people.needsUpdate(people.needsUpdateWrites.length)}</span>
          {/* Confirm-free, like the parked list's Discard: after an app rollback or a removed kind they would wait for ever. */}
          <button
            type="button"
            onClick={() => void people.discardNeedsUpdateWrites().then(() => toast.success(t.people.needsUpdateDiscarded))}
            className="min-h-11 shrink-0 px-2.5 font-semibold text-ink underline decoration-line-strong underline-offset-2"
          >
            {t.people.parked.discard}
          </button>
        </div>
      ) : null}
    </>
  );
  if (people.connection === "online" && people.me?.preview)
    return (
      <div className="mb-4 flex items-center gap-2 rounded-xl bg-highlight-soft py-2 px-3.5 text-meta text-ink-2">
        <Eye size={16} className="shrink-0 text-highlight" />
        <span className="min-w-0 flex-1">{t.shell.previewBanner}</span>
      </div>
    );
  // An archived trip (roadmap U.5c), on every page: calm, the same place and look as the preview's line.
  if (people.viewer?.archived)
    return (
      <div role="status" className="mb-4 flex items-center gap-2 rounded-xl bg-highlight-soft py-2 px-3.5 text-meta text-ink-2" data-testid="archived-banner">
        <Eye size={16} className="shrink-0 text-highlight" />
        <span className="min-w-0 flex-1">{t.shell.archivedBanner}</span>
      </div>
    );
  // The device knows it is offline before any request fails (D.1): say so at once, whatever the last request said.
  if ((people.connection === "online" || people.connection === "loading") && deviceOnline) return parkedLine;
  const s = t.shell.status;
  const waiting = people.pendingWrites + people.pendingExpenseIds.size;
  const signedOut = people.connection === "signed-out";
  const offline = !signedOut && !deviceOnline;
  const Icon = signedOut ? LogIn : offline ? WifiOff : CloudOff;
  return (
    <>
    {parkedLine}
    {/* The live region is the always-mounted wrapper in Shell: one announcement, not two (U10). */}
    <div data-state={signedOut ? "signin" : offline ? "offline" : "stale"} className="mb-4 flex items-center gap-2 rounded-xl bg-highlight-soft py-1 pr-1 pl-3.5 text-meta text-ink-2">
      <Icon size={16} className="shrink-0 text-highlight" aria-hidden />
      <span className="min-w-0 flex-1 py-1">
        <span className="font-semibold text-ink">{signedOut ? s.signedOut : offline ? s.offline : s.stale}</span>{" "}
        {signedOut ? (waiting > 0 ? s.waitingSignIn(waiting) : null) : waiting > 0 ? s.waiting(waiting) : people.canWrite ? s.savesHere : null}
        {people.syncedAt && <span className="text-ink-3"> {s.savedAt(timeAgo(people.syncedAt))}</span>}
      </span>
      {signedOut ? (
        // A real navigation to /api/ (the service worker leaves those alone): the Worker answers with its sign-in page.
        <a href="/api/sign-in" className="flex min-h-11 shrink-0 items-center px-2.5 font-semibold text-ink underline decoration-line-strong underline-offset-2">
          {t.shell.signIn}
        </a>
      ) : (
        <button type="button" onClick={() => people.refresh()} className="min-h-11 shrink-0 px-2.5 font-semibold text-ink underline decoration-line-strong underline-offset-2">
          {t.shell.retry}
        </button>
      )}
    </div>
    </>
  );
}

/** Changes the write queue set aside (lib/write-queue.ts, R4/R5): say so, with Retry and Discard. */
function ParkedLine() {
  const people = usePeople();
  const p = t.people.parked;
  const list = people.parkedWrites;
  const late = list.filter((w) => w.parked?.reason === "late").length;
  return (
    <div data-state="parked" className="mb-4 flex flex-wrap items-center gap-x-2 rounded-xl bg-highlight-soft py-1 pr-1 pl-3.5 text-meta text-ink-2">
      <CloudOff size={16} className="shrink-0 text-highlight" aria-hidden />
      <span className="min-w-0 flex-1 py-1">
        <span className="font-semibold text-ink">{p.count(list.length)}</span> {late > 0 ? p.late(late) : null}
      </span>
      <button type="button" onClick={() => void people.retryParkedWrites()} className="min-h-11 shrink-0 px-2.5 font-semibold text-ink underline decoration-line-strong underline-offset-2">
        {p.retry}
      </button>
      <button
        type="button"
        onClick={() => void people.discardParkedWrites().then(() => toast.success(p.discarded))}
        className="min-h-11 shrink-0 px-2.5 font-semibold text-ink underline decoration-line-strong underline-offset-2"
      >
        {p.discard}
      </button>
    </div>
  );
}

/**
 * Back closes the open sheet instead of leaving the page, on every sheet. One blocker for the whole app (a router
 * supports only one). Android's back never gets here: on a modal <dialog> it fires the dialog's own cancel.
 */
function useBackClosesSheet() {
  const shouldBlock = useCallback<BlockerFunction>(({ historyAction, currentLocation: l }) => {
    if (historyAction !== "POP") return false;
    const state = l.state as { sheet?: boolean; stop?: boolean } | null;
    return backShouldCloseSheet(!!(state?.sheet || state?.stop || l.hash));
  }, []);
  const blocker = useBlocker(shouldBlock);
  useEffect(() => {
    if (blocker.state !== "blocked") return;
    blocker.reset();
    closeTopSheet();
  }, [blocker]);
}

/** The page's own h1 as text, without its decorative glyph. */
function headingText(h1: Element) {
  const copy = h1.cloneNode(true) as Element;
  copy.querySelectorAll("[aria-hidden]").forEach((el) => el.remove());
  return copy.textContent?.trim() ?? "";
}

/**
 * After a route change: name the browser tab after the page, and move focus to its heading so screen readers hear
 * where they landed. Not on first load, and never out of an open sheet. Pages may still be loading, so wait briefly for the h1.
 */
function useRouteFocus() {
  const { pathname } = useLocation();
  const { lang } = useLang();
  const lastPath = useRef<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: lang re-reads the title in the new language
  useEffect(() => {
    const moved = lastPath.current !== null && lastPath.current !== pathname;
    lastPath.current = pathname;
    const from = document.activeElement;
    const settle = (h1: Element | null) => {
      const name = h1 && pathname !== "/" ? headingText(h1) : "";
      document.title = name ? `${name} · ${t.shell.brand}` : t.shell.brand;
      const focusNow = document.activeElement;
      if (!moved || document.querySelector("dialog[open]") || (focusNow !== from && focusNow !== document.body)) return;
      // A page may name a better place than its heading (`data-route-focus`): the row someone came back to, the panel that just opened.
      const target = (document.querySelector("main [data-route-focus]") ?? h1 ?? document.getElementById("main-content")) as HTMLElement | null;
      // A heading is made focusable, without a ring. A link or button already is, and keeps its place in the Tab order and its ring.
      if (target && target.tabIndex < 0) {
        target.setAttribute("tabindex", "-1");
        target.style.outline = "none";
      }
      target?.focus({ preventScroll: true });
    };
    // The heading appears when the page's content does; if it never does, settle without it.
    const cancel = whenPresent(
      () => document.querySelector("main h1"),
      settle,
      1500,
    );
    const fallback = window.setTimeout(() => {
      if (!document.querySelector("main h1")) settle(null);
    }, 1500);
    return () => {
      cancel();
      window.clearTimeout(fallback);
    };
  }, [pathname, lang]);
}

/** Scroll to #id after navigation, waiting for async content, then flash it. */
function useHashScroll() {
  const { hash, key, state } = useLocation();
  // biome-ignore lint/correctness/useExhaustiveDependencies: key changes on every navigation, so re-clicking the same #hash link scrolls again
  useEffect(() => {
    // #id set by opening or stepping an item's detail sheet (TrackedCollection): the card is already where the user is.
    // Or the page someone came back to from Settings (components/Back.tsx `restore`): it keeps the place they were reading.
    const s = state as { sheet?: boolean; restored?: boolean } | null;
    if (!hash || s?.sheet || s?.restored) return;
    const id = readHashId(hash);
    if (!id) return;
    return whenPresent(
      () => document.getElementById(id),
      (el) => {
        el.scrollIntoView({ block: "start", behavior: scrollBehavior() });
        el.classList.remove("flash");
        void el.offsetWidth;
        el.classList.add("flash");
      },
      5000,
    );
  }, [hash, key]);
}
