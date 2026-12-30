/**
 * Navigation config: the single source for the sidebar, mobile tab bar,
 * section hubs, quick links and search. It began from docs/webapp-plan.md (now a historical record); this file is the truth.
 * `group` links a nav entry to PageMeta.group (docs listed on that page).
 *
 * Labels and blurbs come from the interface catalog (t.shell.nav / t.shell.sections)
 * through getters, so they're read at render time in the current language while
 * the objects keep their shape. `zh` is used only for the single decorative glyph
 * in a page's h1 (FeatureScaffold / PageHeader); never render it in nav chrome.
 * A section with one item (Prepare) renders as a single top-level link.
 *
 * What a traveler sees depends on the trip's phase (lib/phase.ts) and on who they are (`NavViewer`, `canOpen`): the phone
 * tabs (TAB_SETS), the sidebar (navLayoutFor), the hubs and the More index (hubGroups), search, and where Back goes (backFor).
 * The shape (decided 2026-12-07, docs/evidence/navigation/README.md):
 *
 *   phone tabs   Home · Days · two for the phase · More        (family: Now · Days · Journal · Map, then Keepsake after the trip)
 *   sidebar      Home, Days; the phase's two shortcuts; the hubs Trip and Explore (and Past planning after the trip)
 *   hubs         /trip (the Trip pages, with Together inside it), /explore, /past-planning, and /more, a short index of them
 *
 * To add a page, add its entry to NAV: it then shows on its section's hub and in search. `canOpen` is the one rule for who
 * is offered a destination, on every surface; the Worker still refuses the data (the security boundary). An owner's page
 * for the trip itself (`settingsPage`) is listed in Settings, "This trip", instead of on a hub.
 */
import type { LucideIcon } from "lucide-react";
import {
  Car,
  ClipboardCheck,
  CalendarDays,
  Compass,
  Hotel,
  House,
  Inbox,
  Landmark,
  Briefcase,
  BookOpen,
  ShoppingBag,
  Sparkles,
  Stamp,
  Ticket,
  UtensilsCrossed,
  Wallet,
  Receipt,
  Scale,
  MapPin,
  Handshake,
  Images,
  Map as MapIcon,
  Users,
  Pencil,
  Clock,
  LayoutGrid,
  History,
  Palette,
  ClipboardList,
  Settings,
  Archive,
  SunMoon,
  Bell,
  Luggage,
  CircleUser,
  FileText,
} from "lucide-react";
import type { Page, Section } from "@/shared/schema";
import { t } from "@/i18n";
import type { PhaseMode } from "@/lib/phase";

export interface NavItem {
  to: string;
  label: string;
  zh: string;
  icon: LucideIcon;
  group?: string;
  blurb: string;
  /** Hidden from family members (the worker refuses them the data anyway). */
  travelersOnly?: true;
  /** Only once the trip is over (the Keepsake): left out of every list before that. */
  afterOnly?: true;
  /**
   * An owner's page for the trip itself (People, Look, the trip profile, History): reached from Settings, "This trip", not from the
   * sidebar, the hubs or More (roadmap U.4). Its address is unchanged, search still finds it, and its Back goes to Settings.
   */
  settingsPage?: true;
  /** Only an owner can use it: the Worker refuses everyone else its data (the look: GET /api/trip/theme, worker/trip-routes.ts). */
  ownersOnly?: true;
  /** A place to change things and nothing else (Edit plan): left out where nothing can be changed (an archived trip, a preview). */
  writersOnly?: true;
}
export interface NavSection {
  id: Section;
  label: string;
  zh: string;
  /** hub route for the section (used by the mobile tab bar) */
  hub: string;
  icon: LucideIcon;
  items: NavItem[];
}

type NavKey = keyof typeof t.shell.nav;

/** A nav entry whose label and blurb follow the current language. `key` is also its route group. */
function item(key: NavKey, to: string, zh: string, icon: LucideIcon, travelersOnly?: true, afterOnly?: true): NavItem {
  return {
    to,
    zh,
    icon,
    group: key,
    ...(travelersOnly ? { travelersOnly } : {}),
    ...(afterOnly ? { afterOnly } : {}),
    get label() {
      return t.shell.nav[key].label;
    },
    get blurb() {
      return t.shell.nav[key].blurb;
    },
  };
}

/** A nav section whose label follows the current language. */
function section(id: Section, zh: string, hub: string, icon: LucideIcon, items: NavItem[]): NavSection {
  return {
    id,
    zh,
    hub,
    icon,
    items,
    get label() {
      return t.shell.sections[id];
    },
  };
}

/** A nav entry with flags of its own beside its route (Object.assign keeps the language getters). */
const flag = (i: NavItem, flags: Pick<NavItem, "settingsPage" | "ownersOnly" | "writersOnly">): NavItem => Object.assign(i, flags);

/** The trip's documents (roadmap phase F): the list; one document is `/documents/<id>` (lib/documents.ts `documentPath`). */
export const DOCUMENTS = "/documents";

/**
 * Every page, by section. `travelersOnly` matches the route table (app/router.tsx `travelersPage` and `deepLinkPage`): a
 * follower is never offered a page that would answer "Just for the travelers" (app/nav.test.ts).
 */
export const NAV: NavSection[] = [
  section("trip", "", "/", House, [
    item("home", "/", "", House),
    item("itinerary", "/itinerary", "", CalendarDays),
    item("bookings", "/bookings", "", Ticket, true),
    // Trip documents (roadmap F.7): on the Trip hub, in More, at the top of the laptop sidebar; never a follower's.
    item("documents", DOCUMENTS, "", FileText, true),
    item("budget", "/budget", "", Wallet, true),
    item("spend", "/spend", "", Receipt, true),
    item("journal", "/journal", "", BookOpen),
    item("keepsake", "/keepsake", "", Images, undefined, true),
    item("decisions", "/decisions", "", Scale, true),
  ]),
  section("explore", "", "/explore", Compass, [
    item("map", "/map", "", MapIcon),
    item("destinations", "/destinations", "", MapPin, true),
    item("hotels", "/hotels", "", Hotel, true),
    item("food", "/food", "", UtensilsCrossed, true),
    item("experiences", "/experiences", "", Sparkles, true),
    item("shopping", "/shopping", "", ShoppingBag, true),
    item("transport", "/transport", "", Car, true),
    item("culture", "/culture", "", Landmark, true),
    item("sources", "/sources", "", BookOpen, true),
  ]),
  section("prepare", "", "/prepare", ClipboardCheck, [item("prepare", "/prepare", "", ClipboardCheck, true)]),
  section("collaborate", "", "/trip", Handshake, [
    item("backlog", "/backlog", "", Inbox, true),
    item("approvals", "/approvals", "", Stamp, true),
    flag(item("people", "/people", "", Users, true), { settingsPage: true }),
    flag(item("history", "/history", "", History, true), { settingsPage: true }),
    flag(item("look", "/look", "", Palette, true), { settingsPage: true, ownersOnly: true }),
    flag(item("profile", "/profile", "", ClipboardList, true), { settingsPage: true }),
    flag(item("editplan", "/plan/edit", "", Pencil, true), { writersOnly: true }),
  ]),
];

/** The Settings page (roadmap U.4): the person's own settings and, for owners, the trip's. Opened from the sidebar's Settings row, the phone header and More. */
export const SETTINGS = "/settings";
export const SETTINGS_ITEM: NavItem = item("settings", SETTINGS, "", Settings);
/** The trip's own pages, in the order Settings lists them under "This trip". */
export const SETTINGS_PAGES: NavItem[] = ["/people", "/look", "/profile", "/history"].map((to) => NAV.flatMap((s) => s.items).find((i) => i.to === to)!);

/**
 * The four places Settings opens (roadmap D.16), each at its own address under /settings: a page of its own on a phone, a panel
 * beside the list on a laptop. `trip` is the travelers' part (never a follower's, nor a traveler's who is previewing the family view).
 */
export const SETTINGS_SECTION_IDS = ["display", "notifications", "trip", "account"] as const;
export type SettingsSectionId = (typeof SETTINGS_SECTION_IDS)[number];
const SECTION_ICONS: Record<SettingsSectionId, LucideIcon> = { display: SunMoon, notifications: Bell, trip: Luggage, account: CircleUser };
export const settingsSectionPath = (id: SettingsSectionId) => `${SETTINGS}/${id}`;
export const SETTINGS_SECTIONS: (NavItem & { id: SettingsSectionId })[] = SETTINGS_SECTION_IDS.map((id) => ({
  id,
  to: settingsSectionPath(id),
  zh: "",
  icon: SECTION_ICONS[id],
  ...(id === "trip" ? { travelersOnly: true as const } : {}),
  get label() {
    return t.settings.sections[id].label;
  },
  get blurb() {
    return t.settings.sections[id].blurb;
  },
}));
/** The section a pathname is in, or undefined (Settings' own list, and every other page). */
export const settingsSectionOf = (pathname: string): SettingsSectionId | undefined => SETTINGS_SECTIONS.find((s) => s.to === pathname)?.id;

/** Every page with a nav entry (the Settings page and the trip's own pages included). */
export const ALL_NAV_ITEMS = [...NAV.flatMap((s) => s.items), SETTINGS_ITEM];

// ------------------------------------------------------------------ hubs
/** The Trip hub: the Trip pages (minus Home and Days) with Together inside it. */
export const TRIP_HUB = "/trip";
export const EXPLORE_HUB = "/explore";
/** After the trip: what was used to plan it (Prepare, Ideas, Approvals, Edit plan), kept to read on one page. */
export const PAST_HUB = "/past-planning";
/** The phone's More tab: a short index of the hubs, what needs an answer, and the ways to Settings, help and feedback. */
export const MORE_HUB = "/more";
/** Where /trip's Together section starts (the old /collaborate address lands on it). */
export const TOGETHER_ANCHOR = "together";

type HubKey = keyof typeof t.shell.hubs;
/** A hub as a row: named as its section is, saying what it holds. Travelers only (a follower's tabs are their whole app). */
function hubItem(key: HubKey, to: string, icon: LucideIcon, label: () => string, afterOnly?: true): NavItem {
  return {
    to,
    zh: "",
    icon,
    travelersOnly: true,
    ...(afterOnly ? { afterOnly } : {}),
    get label() {
      return label();
    },
    get blurb() {
      return t.shell.hubs[key];
    },
  };
}
export const TRIP_ITEM = hubItem("trip", TRIP_HUB, Briefcase, () => t.shell.sections.trip);
export const EXPLORE_ITEM = hubItem("explore", EXPLORE_HUB, Compass, () => t.shell.sections.explore);
export const PAST_ITEM = hubItem("past", PAST_HUB, Archive, () => t.shell.more.pastPlanning, true);
export const HUB_ITEMS: NavItem[] = [TRIP_ITEM, EXPLORE_ITEM, PAST_ITEM];

/** What search finds: every page with a nav entry, the hubs, and each of Settings' four places by its own name. */
export const SEARCH_NAV_ITEMS: NavItem[] = [...ALL_NAV_ITEMS, ...HUB_ITEMS, ...SETTINGS_SECTIONS];

// ------------------------------------------------------------------ who is offered what
/**
 * Whoever is looking, as far as navigation goes (lib/nav-viewer.ts reads it from the signed-in person). A traveler previewing
 * the family view is `isFamily`, and nobody is an owner until /api/me has said so: a privileged row never shows and then goes.
 */
export interface NavViewer {
  isFamily: boolean;
  /** A trip owner (the Look is theirs alone). */
  isOwner: boolean;
  /** Nothing can be changed: an archived trip, a preview. */
  readOnly?: boolean;
  /** No notification settings for this person (signed out, or a read-only trip). */
  noNotifications?: boolean;
}
export const TRAVELER: NavViewer = { isFamily: false, isOwner: false };

type Offered = Pick<NavItem, "to" | "travelersOnly" | "ownersOnly" | "afterOnly" | "writersOnly">;
/**
 * The one rule for whether a destination is offered to this person in this phase. The sidebar, the tabs, the hubs, More,
 * search (its results and its empty-query shortcuts) and Settings' list all ask it, so none of them offers a page that
 * then refuses the person. It hides rows; it protects nothing (the Worker does that).
 */
export function canOpen(i: Offered, viewer: NavViewer, mode: PhaseMode): boolean {
  if (i.travelersOnly && viewer.isFamily) return false;
  if (i.ownersOnly && !viewer.isOwner) return false;
  if (i.afterOnly && mode !== "after") return false;
  if (i.writersOnly && viewer.readOnly) return false;
  if (i.to === settingsSectionPath("notifications") && viewer.noNotifications) return false;
  return true;
}

/** Settings, its four places and the trip's own pages under "This trip": the part of the app that belongs to no tab. */
export const inSettingsArea = (pathname: string): boolean => pathname === SETTINGS || pathname.startsWith(`${SETTINGS}/`) || SETTINGS_PAGES.some((i) => i.to === pathname);

/** Which section a pathname belongs to (for the tab bar & sidebar highlight). */
export function sectionFor(pathname: string, pageSection?: Section): Section {
  if (pageSection) return pageSection;
  const first = "/" + (pathname.split("/")[1] ?? "");
  if (first === "/") return "trip";
  if (first === EXPLORE_HUB) return "explore";
  if (first === TRIP_HUB) return "trip";
  for (const s of NAV) if (s.items.some((i) => i.to !== "/" && (i.to === first || i.to.startsWith(first + "/")))) return s.id;
  return "trip";
}

/** Nav entry for a route group (e.g. "food" -> Food 美食). */
export const navForGroup = (group: string) => ALL_NAV_ITEMS.find((i) => i.group === group);

const under = (pathname: string, to: string) => pathname === to || pathname.startsWith(`${to}/`);

/** After the trip these are Past planning: kept to read, out of the way. */
export const ARCHIVED_AFTER_TRIP = ["/prepare", "/backlog", "/approvals", "/plan/edit"];
/** Steps reached from Home (its card, a notification, the phone's share sheet): Home is their parent. */
const HOME_STEPS = ["/share", "/wrap-up"];

/**
 * The hub a traveler's page is listed on in this phase: /explore for the Explore pages, /past-planning after the trip for
 * what planned it, else /trip. Null for Home, the days, the hubs themselves, More and the Settings area.
 */
export function parentHub(pathname: string, section: Section, mode: PhaseMode): string | null {
  if (inSettingsArea(pathname)) return null;
  if (pathname === "/" || under(pathname, "/itinerary") || HOME_STEPS.includes(pathname)) return null;
  if ([TRIP_HUB, EXPLORE_HUB, PAST_HUB, MORE_HUB].includes(pathname)) return null;
  if (mode === "after" && ARCHIVED_AFTER_TRIP.some((a) => under(pathname, a))) return PAST_HUB;
  return section === "explore" ? EXPLORE_HUB : TRIP_HUB;
}

// ------------------------------------------------------------------ tab bar
export type TabKey = "home" | "itinerary" | "explore" | "prepare" | "journal" | "keepsake" | "map" | "spend" | "more";
export interface Tab {
  key: TabKey;
  to: string;
  label: string;
  icon: LucideIcon;
}

/** A tab whose label follows the current language (the matching nav entry or section). */
function tab(key: TabKey, to: string, icon: LucideIcon, label: () => string): Tab {
  return {
    key,
    to,
    icon,
    get label() {
      return label();
    },
  };
}

/**
 * The travelers' five phone tabs in each phase. Home is always first, Days second and More last: only the two in the middle
 * follow the trip (Explore and Prepare before it, Map and Spend on it, Journal and Spend after it), so the way to everything
 * else never moves (decided 2026-12-07). The final week keeps the planning tabs; Home is what changes that week.
 */
const home = tab("home", "/", House, () => t.shell.nav.home.label);
const days = tab("itinerary", "/itinerary", CalendarDays, () => t.shell.nav.itinerary.label);
const more = tab("more", MORE_HUB, LayoutGrid, () => t.shell.more.title);
const money = tab("spend", "/spend", Wallet, () => t.shell.nav.spend.label);
const PLANNING_TABS: Tab[] = [home, days, tab("explore", EXPLORE_HUB, Compass, () => t.shell.sections.explore), tab("prepare", "/prepare", ClipboardCheck, () => t.shell.nav.prepare.label), more];
export const TAB_SETS: Record<PhaseMode, Tab[]> = {
  planning: PLANNING_TABS,
  "final-week": PLANNING_TABS,
  trip: [home, days, tab("map", "/map", MapIcon, () => t.shell.nav.map.label), money, more],
  after: [home, days, tab("journal", "/journal", BookOpen, () => t.shell.nav.journal.label), money, more],
};

/** The two tabs in the middle: what the phase puts up front. */
export const stageTabs = (mode: PhaseMode): Tab[] => TAB_SETS[mode].slice(2, 4);

/**
 * Which tab lights up for a pathname + its section; "" for none. A page lights its own tab, else the tab of the hub it is
 * listed on (a list under Explore while Explore is a tab), else More, the way to everything else. The Settings area lights
 * nothing, for travelers and family alike: it is opened from the header on every page and belongs to no tab.
 */
export function tabFor(pathname: string, section: Section, isFamily = false, mode: PhaseMode = "planning"): TabKey | "" {
  if (inSettingsArea(pathname)) return "";
  if (pathname === "/" || HOME_STEPS.includes(pathname)) return "home";
  const tabs = tabsFor(isFamily, mode);
  const own = tabs.find((x) => x.to !== "/" && under(pathname, x.to));
  if (own) return own.key;
  if (isFamily) return "";
  const hub = parentHub(pathname, section, mode);
  return tabs.find((x) => x.to === hub)?.key ?? "more";
}

// ------------------------------------------------------------------ sidebar / menu layout
export interface NavGroup {
  key: string;
  /** Group heading on a hub page; the sidebar's groups have none. */
  label?: string;
  /** The element id of the group's section on its hub page (a link can land on it). */
  anchor?: string;
  items: NavItem[];
}

const find = (to: string) => ALL_NAV_ITEMS.find((i) => i.to === to)!;

/** What each phase puts up front in the sidebar, after Home and Days: the two pages most used then. */
export const STAGE_SHORTCUTS: Record<PhaseMode, string[]> = {
  planning: ["/prepare", "/bookings"],
  "final-week": ["/prepare", "/bookings"],
  trip: ["/map", "/spend"],
  after: ["/journal", "/spend"],
};

/** A copy of a nav entry with another label. Only for a page that is genuinely a different destination for a role (the family's Now). */
function relabel(i: NavItem, label: () => string): NavItem {
  return {
    ...i,
    get label() {
      return label();
    },
  };
}

/**
 * The laptop sidebar, short enough for a 1280 by 720 screen in every phase. A traveler: Home and Days (`top`); the phase's
 * two shortcuts (`now`); then the hubs as rows of their own (`hubs`): Trip, Explore and, after the trip, Past planning.
 * Everything else is one press further, on a hub. A family member: their tabs, in the tabs' order.
 */
export function navLayoutFor(isFamily: boolean, mode: PhaseMode = "planning"): NavGroup[] {
  if (isFamily) return [{ key: "top", items: tabsFor(true, mode).map((x) => (x.to === "/" ? relabel(find("/"), () => t.family.nav.now) : { ...find(x.to) })) }];
  return [
    // Documents with Home and Days (F.2 finding.md): no count or dot on it; the Trip hub says what changed. After the trip the sidebar has a
    // row more (Past planning) and eight did not fit at 1280 by 720 (e2e/routes.spec.ts), so then Documents is on the Trip hub only.
    { key: "top", items: [find("/"), find("/itinerary"), ...(mode === "after" ? [] : [find(DOCUMENTS)])] },
    { key: "now", items: STAGE_SHORTCUTS[mode].map(find) },
    { key: "hubs", items: HUB_ITEMS.filter((i) => canOpen(i, TRAVELER, mode)) },
  ];
}

/**
 * The sidebar row to light for a pathname: Settings for its whole area; a row's own page and the pages under it; else the
 * hub the page is listed on. Null when no row fits (More, which the sidebar does not have).
 */
export function sidebarActive(pathname: string, section: Section, isFamily: boolean, mode: PhaseMode): string | null {
  if (inSettingsArea(pathname)) return SETTINGS;
  if (pathname === "/" || HOME_STEPS.includes(pathname)) return "/";
  const rows = navLayoutFor(isFamily, mode).flatMap((g) => g.items.map((i) => i.to));
  const own = rows.find((to) => to !== "/" && under(pathname, to));
  if (own) return own;
  if (isFamily) return null;
  const hub = parentHub(pathname, section, mode);
  return hub && rows.includes(hub) ? hub : null;
}

// ------------------------------------------------------------------ hubs' contents
/**
 * The More index (the phone's last tab), in the same order in every phase: Bookings, and Approvals while something there
 * waits for this person's answer (`awaiting`); the hubs, each one row; then Settings (the page adds Help, Feedback and All
 * trips beside it). About seven rows, where it used to unfold sixteen pages.
 */
export function moreGroups(mode: PhaseMode, viewer: NavViewer = TRAVELER, awaiting = 0): NavGroup[] {
  const groups: NavGroup[] = [
    { key: "quick", items: [find("/bookings"), find(DOCUMENTS), ...(awaiting > 0 ? [find("/approvals")] : [])] },
    { key: "hubs", items: HUB_ITEMS },
    { key: "account", items: [SETTINGS_ITEM] },
  ];
  return groups.map((g) => ({ ...g, items: g.items.filter((i) => canOpen(i, viewer, mode)) })).filter((g) => g.items.length > 0);
}

/**
 * A hub page's groups, for this person in this phase.
 *   /trip            the Trip pages (untitled: the page is already called Trip), with Prepare at their end; then Together
 *                    (Ideas, Approvals, Edit plan). After the trip those four are one row instead: Past planning.
 *   /explore         its lists, one untitled group.
 *   /past-planning   Prepare, Ideas, Approvals and Edit plan, after the trip.
 *   /more            moreGroups.
 * The trip's own pages (People, Trip look, Trip profile, History) open from Settings, "This trip" (roadmap U.4).
 */
export function hubGroups(hub: string, mode: PhaseMode = "planning", viewer: NavViewer = TRAVELER, awaiting = 0): NavGroup[] {
  const sec = (s: Section) => NAV.find((n) => n.id === s)!;
  if (hub === MORE_HUB) return moreGroups(mode, viewer, awaiting);
  const past = new Set(mode === "after" ? ARCHIVED_AFTER_TRIP : []);
  const together = sec("collaborate");
  const groups: NavGroup[] =
    hub === EXPLORE_HUB
      ? [{ key: "explore", items: sec("explore").items }]
      : hub === PAST_HUB
        ? [{ key: "past", items: ARCHIVED_AFTER_TRIP.map(find) }]
        : hub === TRIP_HUB
          ? [
              { key: "trip", items: [...sec("trip").items.filter((i) => i.to !== "/" && i.to !== "/itinerary"), ...sec("prepare").items].filter((i) => !past.has(i.to)) },
              {
                key: "collaborate",
                anchor: TOGETHER_ANCHOR,
                get label() {
                  return together.label;
                },
                items: together.items.filter((i) => !i.settingsPage && !past.has(i.to)),
              },
              { key: "past", items: [PAST_ITEM] },
            ]
          : [];
  return groups.map((g) => Object.assign(g, { items: g.items.filter((i) => canOpen(i, viewer, mode)) })).filter((g) => g.items.length > 0);
}

/** Family get four tabs: where the travelers are, each day, the journal and the map. */
const FAMILY_TABS: Tab[] = [
  tab("home", "/", Clock, () => t.family.nav.now),
  tab("itinerary", "/itinerary", CalendarDays, () => t.shell.nav.itinerary.label),
  tab("journal", "/journal", BookOpen, () => t.shell.nav.journal.label),
  tab("map", "/map", MapIcon, () => t.shell.nav.map.label),
];
/** After the trip the family's Keepsake is a fifth tab, after the Map: the four they know keep their places. */
const FAMILY_TABS_AFTER: Tab[] = [...FAMILY_TABS, tab("keepsake", "/keepsake", Images, () => t.shell.nav.keepsake.label)];
/** The phone tabs: family get theirs (with the Keepsake once the trip is over); travelers get the phase's set. */
export const tabsFor = (isFamily: boolean, mode: PhaseMode = "planning"): Tab[] => (isFamily ? (mode === "after" ? FAMILY_TABS_AFTER : FAMILY_TABS) : TAB_SETS[mode]);

// ------------------------------------------------------------------ back
export interface Back {
  to: string;
  label: string;
  /** The page places the link itself (in its own sticky bar or column) with <Back inPage />; the shell leaves it out. */
  inPage?: true;
  /** Going back to where the person was reading (out of Settings): the page keeps its place instead of jumping to a #hash. */
  restore?: true;
}

/**
 * The trip's top pages: Home, the days, the hubs and Settings. Each phase's tabs are top pages in that phase too
 * (`isTopPage`). Every other page has a parent, which `backFor` gives (roadmap U.3; app/nav.test.ts walks the route table
 * and fails on a route that has neither).
 */
export const TOP_PAGES: readonly string[] = ["/", "/itinerary", TRIP_HUB, EXPLORE_HUB, PAST_HUB, MORE_HUB, SETTINGS];

/** A page with nothing above it, for this person in this phase: a top page or one of the phase's tabs. */
export const isTopPage = (pathname: string, isFamily: boolean, mode: PhaseMode): boolean =>
  TOP_PAGES.includes(pathname) || tabsFor(isFamily, mode).some((x) => x.to === pathname);

/**
 * A safe place to return to from the Settings area: an address inside this app (one leading slash, never a host or a
 * scheme) and outside that area, so Back can neither leave the app nor loop. Anything else is undefined (Back goes Home).
 */
export function safeOrigin(origin: string | null | undefined): string | undefined {
  if (!origin || !/^\/(?![/\\])/.test(origin) || /[\u0000-\u001f]/.test(origin)) return undefined;
  const pathname = origin.split(/[?#]/)[0];
  return inSettingsArea(pathname) ? undefined : origin;
}

/** The name on a Back link out of Settings: the page that was open, by its nav label ("Days" for one day), else plain "Back". */
function originLabel(origin: string): string {
  const pathname = origin.split(/[?#]/)[0];
  if (pathname === "/") return find("/").label;
  const hit = [...ALL_NAV_ITEMS, ...HUB_ITEMS].filter((i) => i.to !== "/" && under(pathname, i.to)).sort((a, b) => b.to.length - a.to.length)[0];
  return hit?.label ?? (pathname === MORE_HUB ? t.shell.more.title : t.common.back);
}

/**
 * Where Back goes from a pathname: the route table for pages under another page, then the hub a page is listed on
 * (hubFor). The one answer to "what is this page's parent" in the trip app.
 * `page` is the markdown page at that path, if any (guides go back to their group's page). `origin` is where the person
 * was before they opened the Settings area (lib/settings-origin.ts): leaving Settings returns there, else Home.
 */
export function backFor(pathname: string, ctx: { isFamily: boolean; mode: PhaseMode; page?: Pick<Page, "group" | "slug" | "topic">; wide?: boolean; origin?: string | null }): Back | null {
  const { isFamily, mode, page, wide = false } = ctx;
  const label = (to: string) => ALL_NAV_ITEMS.find((i) => i.to === to)?.label ?? "";
  // A day: back to the list of days (its own sticky bar holds the link).
  if (/^\/itinerary\/[^/]+$/.test(pathname)) {
    const tabbed = tabsFor(isFamily, mode).find((x) => x.to === "/itinerary");
    return { to: "/itinerary", label: tabbed?.label ?? label("/itinerary"), inPage: true };
  }
  // The trip's own pages are reached from Settings, "This trip" (roadmap U.4, D.16), for everyone who can open them.
  if (SETTINGS_PAGES.some((i) => i.to === pathname)) return { to: settingsSectionPath("trip"), label: t.settings.sections.trip.label };
  // One of Settings' four places: on a phone a page under Settings; on a laptop a panel beside Settings' list, so its way back is Settings' own.
  if (settingsSectionOf(pathname) && !wide) return { to: SETTINGS, label: SETTINGS_ITEM.label };
  // Settings is opened from every page and is on no tab: its way back is the page the person came from, at the place
  // they were reading, and Home on a direct visit (roadmap D.14, O-F25; the origin, 2026-12-07).
  if (pathname === SETTINGS || settingsSectionOf(pathname)) {
    const origin = safeOrigin(ctx.origin);
    return origin && origin !== "/" ? { to: origin, label: originLabel(origin), restore: true } : { to: "/", label: label("/") };
  }
  if (/^\/destinations\/[^/]+$/.test(pathname)) return { to: "/destinations", label: label("/destinations") };
  // A document: the reader places its own Back (to where the person came from; on a direct visit, Documents: F.2 reader.md).
  if (/^\/documents\/[^/]+$/.test(pathname)) return { to: DOCUMENTS, label: t.documents.title, inPage: true };
  if (pathname === "/prepare/tasks" || pathname === "/prepare/tips") return { to: "/prepare", label: label("/prepare") };
  // Plan editing: a kind's list and a row's form each place their own link (to the editor's first screen, or the kind's list).
  if (pathname.startsWith("/plan/edit/")) return { to: "/plan/edit", label: label("/plan/edit"), inPage: true };
  // Steps reached from Home (its card, a notification, the phone's share sheet): they place their own way home.
  if (HOME_STEPS.includes(pathname)) return { to: "/", label: label("/"), inPage: true };
  // A markdown guide: back to its group's page (a Prepare topic places the link in its centred column).
  if (page) {
    const nav = navForGroup(page.group);
    if (nav && nav.to !== `/${page.slug}`) return { to: nav.to, label: nav.label, ...(page.group === "prepare" && page.topic ? { inPage: true as const } : {}) };
    return null;
  }
  return hubFor(pathname, isFamily, mode, wide);
}

/**
 * The page above a listed page, the same at every width: the hub it is listed on (`parentHub`). Null for a page the
 * person's own bar already shows (a phone tab; on a laptop, `wide`, a sidebar row) and for family members (their tabs are
 * the whole app). A hub that is not a tab goes back to More on a phone, where it is listed.
 */
export function hubFor(pathname: string, isFamily: boolean, mode: PhaseMode = "planning", wide = false): Back | null {
  if (isFamily) return null;
  if (pathname === "/" || pathname === "/itinerary" || pathname === MORE_HUB) return null;
  const shown = wide ? navLayoutFor(false, mode).flatMap((g) => g.items.map((i) => i.to)) : TAB_SETS[mode].map((x) => x.to);
  if (shown.includes(pathname)) return null;
  const hubs = HUB_ITEMS.filter((i) => canOpen(i, TRAVELER, mode));
  if (hubs.some((i) => i.to === pathname)) return wide ? null : { to: MORE_HUB, label: t.shell.more.title };
  const owner = NAV.find((s) => s.items.some((i) => i.to === pathname));
  if (!owner) return null;
  const hub = hubs.find((i) => i.to === parentHub(pathname, owner.id, mode));
  return hub ? { to: hub.to, label: hub.label } : null;
}

/** Quick "Drop an idea" link target (the Ideas composer sits at the top of that page). */
export const DROP_IDEA_HREF = "/backlog";
