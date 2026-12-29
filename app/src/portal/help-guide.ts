/**
 * What the help page says about a trip's phone tabs and sidebar groups (roadmap U.6).
 *
 * The NAMES come from the app's own labels (i18n/*\/navWords.ts, which shell.ts and family.ts take theirs from), so renaming a tab
 * renames it here. What each one is FOR is written in i18n/*\/portalHelp.ts, one entry per tab key and group key. This file
 * lists the keys: `TAB_KEYS` is a `Record<TabKey, …>` so adding a tab to app/nav.ts fails the type check here, and
 * src/portal/help-guide.test.ts fails on any tab or sidebar group that is shown in the app and missing here or in either language.
 */
import { BookOpen, CalendarDays, ClipboardCheck, Compass, House, Images, LayoutGrid, Map as MapIcon, Wallet } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { TabKey } from "@/app/nav";
import { navWords as en } from "@/i18n/en/navWords";
import { navWords as esMX } from "@/i18n/es-MX/navWords";
import { portalHelp as helpEn } from "@/i18n/en/portalHelp";
import { portalHelp as helpEs } from "@/i18n/es-MX/portalHelp";
import { portalLang } from "./text";

type Words = typeof en;

/** The sidebar's groups (app/nav.ts navLayoutFor): Home and Days, the phase's two shortcuts, the hubs. None has a heading. */
export const GROUP_KEYS = ["top", "now", "hubs"] as const;
export type GroupKey = (typeof GROUP_KEYS)[number];

/** Each phone tab: the icon the tab bar draws for it, and where its name is in the app's labels. */
const TABS: Record<TabKey, { icon: LucideIcon; name: (w: Words) => string }> = {
  home: { icon: House, name: (w) => w.nav.home },
  itinerary: { icon: CalendarDays, name: (w) => w.nav.itinerary },
  explore: { icon: Compass, name: (w) => w.sections.explore },
  prepare: { icon: ClipboardCheck, name: (w) => w.nav.prepare },
  journal: { icon: BookOpen, name: (w) => w.nav.journal },
  keepsake: { icon: Images, name: (w) => w.nav.keepsake },
  map: { icon: MapIcon, name: (w) => w.nav.map },
  spend: { icon: Wallet, name: (w) => w.nav.spend },
  more: { icon: LayoutGrid, name: (w) => w.more.title },
};
export const TAB_KEYS = Object.keys(TABS) as TabKey[];

const GROUP_NAMES: Record<GroupKey, ((w: Words) => string) | null> = { top: null, now: null, hubs: null };

export const wordsFor = (lang: "en" | "es-MX"): Words => (lang === "es-MX" ? esMX : en);
export const helpFor = (lang: "en" | "es-MX") => (lang === "es-MX" ? helpEs : helpEn);

export const tabIcon = (key: TabKey): LucideIcon => TABS[key].icon;
/** A phone tab's name as the app's own tab bar says it (travelers; a follower's Home is "Now", said with it). */
export const tabName = (key: TabKey, lang = portalLang()): string => TABS[key].name(wordsFor(lang));
/** A sidebar group's heading as the sidebar says it; null for the top block. */
export const groupName = (key: GroupKey, lang = portalLang()): string | null => GROUP_NAMES[key]?.(wordsFor(lang)) ?? null;
/** The followers' name for Home (family.nav.now). */
export const followerHome = (lang = portalLang()): string => wordsFor(lang).now;
