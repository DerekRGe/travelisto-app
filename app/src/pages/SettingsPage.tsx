/**
 * Settings (/settings, roadmap U.4; its shape, roadmap D.16): a short list of four places, each at an address of its own.
 *
 *   Display & language   /settings/display         language (the account's), appearance, prices and the Add button (this device's)
 *   Notifications        /settings/notifications   the switch, the kinds, this device, "Send a test"
 *   This trip            /settings/trip            travelers: the trip's pages, its group rules, languages and currencies, the family preview
 *   Help & account       /settings/account         help, feedback, every trip, sign out
 *
 * Each row of the list says the choice in force ("English · Dark"), so most visits end at the list. On a phone a place is a
 * page of its own, with Back to Settings (app/nav.ts `backFor`); coming back, focus returns to the row that was opened. On
 * a laptop the list stays beside the open place, and /settings opens the first one.
 *
 * The sidebar's Settings row, the phone header (a traveler's avatar, a follower's "Settings") and More's Settings row open it;
 * Back from it returns to the page the person came from (app/nav.ts backFor). The trip's own pages keep their addresses; their Back comes
 * to "This trip". Followers never get "This trip", nor does a traveler previewing the family view; someone signed out or on
 * a read-only trip has no Notifications. The address of a place this person does not have opens the list.
 */
import clsx from "clsx";
import { ChevronRight } from "lucide-react";
import { useEffect, useId, useRef } from "react";
import { Link, Navigate, useLocation } from "react-router";
import { canOpen, SETTINGS, SETTINGS_SECTIONS, type SettingsSectionId, settingsSectionOf } from "@/app/nav";
import { Avatar } from "@/components/Avatar";
import { useWide } from "@/components/Back";
import { NotificationSettings, useNotificationSummary } from "@/components/NotificationSettings";
import { PageHeader } from "@/components/PageHeader";
import { AccountSettings } from "@/components/settings/AccountSettings";
import { DisplaySettings } from "@/components/settings/DisplaySettings";
import { TripSettings } from "@/components/settings/TripSettings";
import { SETTINGS_HINT, SETTINGS_LINK_ROW, SettingsGroup } from "@/components/ui/SettingsGroup";
import { t, useLang } from "@/i18n";
import { useShownCurrency } from "@/lib/currency";
import { scrollBehavior } from "@/lib/motion";
import { useNavViewer } from "@/lib/nav-viewer";
import { usePeople } from "@/lib/people";
import { usePhase } from "@/lib/phase";
import { useTheme } from "@/lib/theme";
import { shortName } from "@/shared/languages";
import { tripSettings } from "@/shared/trip-settings";

/** The place a phone last had open: back on the list, focus returns to its row. */
let lastOpened: SettingsSectionId | null = null;

export default function SettingsPage() {
  const asked = settingsSectionOf(useLocation().pathname);
  const people = usePeople();
  const wide = useWide();
  const viewer = useNavViewer();
  const { mode } = usePhase();
  // The same rule search uses for these places (app/nav.ts canOpen); "This trip" also waits until someone is known to be a traveler.
  const sections = SETTINGS_SECTIONS.filter((s) => canOpen(s, viewer, mode) && (s.id !== "trip" || people.isTraveler));
  const open = sections.find((s) => s.id === asked);
  // Read once for each address, as the list is drawn: the row to come back to.
  const arrival = useRef<{ asked: typeof asked; returnTo: SettingsSectionId | null } | null>(null);
  if (arrival.current?.asked !== asked || !arrival.current) arrival.current = { asked, returnTo: asked ? null : lastOpened };
  const { returnTo } = arrival.current;
  useEffect(() => {
    lastOpened = asked ?? null;
  }, [asked]);
  const panelTitle = useId();
  // On a laptop the list and the open place share the page. With large text they stack (below), and a place chosen from the
  // list opens under it, out of sight: route focus moves to its name without scrolling (Shell useRouteFocus), so bring it into
  // view here. Only for a place chosen on this page, not on arriving; beside the list the name is already in view and nothing moves.
  const panelHeading = useRef<HTMLHeadingElement>(null);
  const shownBefore = useRef(asked);
  useEffect(() => {
    if (shownBefore.current === asked) return;
    shownBefore.current = asked;
    const h = panelHeading.current;
    if (!wide || !asked || !h) return;
    const r = h.getBoundingClientRect();
    if (r.top < 0 || r.bottom > window.innerHeight) h.scrollIntoView({ block: "start", behavior: scrollBehavior() });
  }, [asked, wide]);

  // The address of a place this person does not have. While /api/me is still on its way, wait: it may yet be theirs.
  if (asked && !open) {
    if (people.connection === "loading") return <PageHeader title={t.settings.title} />;
    return <Navigate to={SETTINGS} replace />;
  }

  if (wide) {
    const shown = open ?? sections[0];
    return (
      <div className="max-w-4xl">
        <PageHeader title={t.settings.title} />
        {/* The list beside the open place where there is room for both (40rem); with large text there is not, and the place
            follows the list instead (roadmap D.18). */}
        <div className="@container">
        <div className="grid items-start gap-8 @min-[40rem]:grid-cols-[14rem_minmax(0,1fr)] xl:@min-[40rem]:grid-cols-[16rem_minmax(0,36rem)] xl:gap-12">
          <nav aria-label={t.settings.title} className="top-[calc(2.5rem+var(--dev-bar-h,0px))] grid gap-4 @min-[40rem]:sticky">
            <SettingsUser />
            <ul className="grid gap-0.5">
              {sections.map((s) => (
                <li key={s.id}>
                  <Link
                    to={s.to}
                    aria-current={s.id === shown.id ? "page" : undefined}
                    className={clsx("press flex min-h-12 items-center gap-3 rounded-xl border px-3 py-2 text-sm transition-colors duration-(--motion-fast)", s.id === shown.id ? "border-(--card-edge) bg-card" : "border-transparent hover:bg-sunken")}
                  >
                    <s.icon size={18} className={clsx("shrink-0", s.id === shown.id ? "text-ink" : "text-ink-3")} aria-hidden />
                    <span className="min-w-0 flex-1">
                      <span className={clsx("block text-ink", s.id === shown.id ? "font-semibold" : "font-medium")}>{s.label}</span>
                      <SectionSummary id={s.id} />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
          <section aria-labelledby={panelTitle} className="grid gap-5">
            {/* Opened from the list, focus lands on the place's name (Shell, useRouteFocus); arriving at Settings itself, on the page's. */}
            <h2 ref={panelHeading} id={panelTitle} className="font-display text-xl font-medium text-ink" {...(open ? { "data-route-focus": "" } : {})}>
              {shown.label}
            </h2>
            <SectionPanel id={shown.id} />
          </section>
        </div>
        </div>
      </div>
    );
  }

  if (open)
    return (
      <div className="max-w-xl">
        <PageHeader title={open.label} />
        <div className="grid gap-5">
          <SectionPanel id={open.id} />
        </div>
      </div>
    );

  return (
    // Left-aligned in the page column like every other page, and kept narrow (roadmap D.14, O-F25).
    <div className="max-w-xl">
      <PageHeader title={t.settings.title} />
      <div className="grid gap-5">
        <SettingsUser />
        <SettingsGroup label={t.settings.title}>
          {sections.map((s) => (
            <Link key={s.id} to={s.to} className={SETTINGS_LINK_ROW} {...(returnTo === s.id ? { "data-route-focus": "" } : {})}>
              <s.icon size={20} className="shrink-0 text-ink-3" aria-hidden />
              <span className="min-w-0 flex-1">
                <span className="block font-medium text-ink">{s.label}</span>
                <SectionSummary id={s.id} />
              </span>
              <ChevronRight size={16} className="shrink-0 text-ink-3" aria-hidden />
            </Link>
          ))}
        </SettingsGroup>
      </div>
    </div>
  );
}

function SectionPanel({ id }: { id: SettingsSectionId }) {
  if (id === "display") return <DisplaySettings />;
  if (id === "notifications") return <NotificationSettings />;
  if (id === "trip") return <TripSettings />;
  return <AccountSettings />;
}

/** The line under a place's name in the list: the choices in force, or what the place holds. One line, never a paragraph. */
function SectionSummary({ id }: { id: SettingsSectionId }) {
  if (id === "display") return <DisplaySummary />;
  if (id === "notifications") return <NotificationSummary />;
  return <SummaryLine id={id}>{id === "account" ? t.settings.accountSummary : <TripSummary />}</SummaryLine>;
}

const SummaryLine = ({ id, children }: { id: SettingsSectionId; children: React.ReactNode }) => (
  <span className={SETTINGS_HINT} data-testid={`settings-summary-${id}`}>
    {children}
  </span>
);

/** "English · Dark · XAB": the language when the trip offers more than one, the appearance, and a traveler's currency for prices. */
function DisplaySummary() {
  const { lang } = useLang();
  const { mode } = useTheme();
  const currency = useShownCurrency();
  const { isFamily } = usePeople();
  const parts = [tripSettings().languages.length > 1 ? shortName(lang) : null, t.shell.themeNames[mode], isFamily ? null : currency].filter(Boolean);
  return <SummaryLine id="display">{parts.join(" · ")}</SummaryLine>;
}

function NotificationSummary() {
  return <SummaryLine id="notifications">{useNotificationSummary()}</SummaryLine>;
}

function TripSummary() {
  return usePeople().viewer?.admin ? t.settings.tripSummaryOwner : t.settings.tripSummaryTraveler;
}

/** Who is signed in, at the top of Settings: name and role. Offline or still connecting, the plain status line. */
function SettingsUser() {
  const people = usePeople();
  const name = people.isFamily ? people.viewer?.name : people.me?.name;
  if (!name) return <p className="px-1.5 text-sm text-ink-2">{people.connection === "loading" ? t.shell.connecting : t.shell.readOnly}</p>;
  return (
    <div className="flex min-w-0 items-center gap-3 px-1.5">
      <Avatar name={name} size={44} decorative />
      <div className="min-w-0">
        <div className="truncate text-base font-semibold text-ink">{name}</div>
        <div className="text-meta text-ink-2">{people.isFamily ? t.shell.familyReadOnly : people.me?.admin ? t.members.roles.owner : t.shell.travelerRole}</div>
      </div>
    </div>
  );
}
