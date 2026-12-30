/**
 * Settings → This trip (roadmap U.4, D.16): what everyone on the trip shares, for travelers only. Each part only to whom
 * it was open before it moved here:
 *
 *   the trip's pages   People, Trip look (owners: `ownersOnly`), Trip profile, History. They keep their addresses.
 *   Group rules        the owner changes them, with "Apply changes"; other travelers read them (GroupRulesSettings).
 *   Assistant          owners, where the host has one: whether it helps with this trip (roadmap G.11).
 *   Languages          owners: which languages the app is offered in.
 *   Currencies         the trip's list, and "Add a currency" for a traveler who can write (lib/currency.tsx).
 *   Preview            a traveler's look at the family view. It changes this device only, never the person's role.
 */
import { ChevronRight, Eye } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { SETTINGS_PAGES } from "@/app/nav";
import { GroupRulesSettings } from "@/components/GroupRulesSettings";
import { SETTINGS_HINT, SETTINGS_LINK_ROW, SettingsAction, SettingsGroup, SwitchRow } from "@/components/ui/SettingsGroup";
import { t } from "@/i18n";
import { ASSISTANT_DISPLAY_NAME } from "@/lib/assistant";
import { AddCurrency, canAddCurrency, useDisplayCurrency } from "@/lib/currency";
import { usePeople } from "@/lib/people";
import { useSwitch } from "@/lib/switches";
import { api } from "@/lib/people-api";
import { toast } from "@/lib/toast";
import { setViewingAsFamily } from "@/lib/view-as";
import { LANGS, nativeName, type Lang } from "@/shared/languages";
import { hoursOn } from "@/shared/availability";
import { installTripSettings, parseTripSettings, tripSettings, type TripSettings as TripSettingsRecord } from "@/shared/trip-settings";

export function TripSettings() {
  const people = usePeople();
  const owner = !!people.viewer?.admin;
  const blurbs: Record<string, string> = t.settings.pageBlurbs;
  return (
    <>
      <p className="-mt-2 px-1.5 text-sm text-ink-2">{t.settings.tripScope}</p>
      <SettingsGroup label={t.settings.sections.trip.label}>
        {SETTINGS_PAGES.filter((i) => owner || !i.ownersOnly).map((i) => (
          <Link key={i.to} to={i.to} className={SETTINGS_LINK_ROW}>
            <i.icon size={18} className="shrink-0 text-ink-3" aria-hidden />
            <span className="min-w-0 flex-1">
              <span className="block font-medium text-ink">{i.label}</span>
              <span className={SETTINGS_HINT}>{blurbs[i.to.slice(1)]}</span>
            </span>
            <ChevronRight size={16} className="shrink-0 text-ink-3" aria-hidden />
          </Link>
        ))}
      </SettingsGroup>
      <GroupRulesSettings />
      <AssistantSetting />
      <UnavailableHoursSetting />
      <TripLanguagesSettings />
      <TripCurrencies />
      <FamilyPreview />
    </>
  );
}

/**
 * An owner's choice of the languages this trip's app is offered in (roadmap 5.14), from the languages that have an interface catalogue.
 * Saved through PUT /api/trip/languages, which checks the same list; the app reloads after, because the trip's settings load at start.
 */
function TripLanguagesSettings() {
  const people = usePeople();
  const [picked, setPicked] = useState<Lang[]>(() => [...tripSettings().languages]);
  const [busy, setBusy] = useState(false);
  if (!people.me?.admin) return null;
  const same = picked.length === tripSettings().languages.length && picked.every((l) => tripSettings().languages.includes(l));
  const save = async () => {
    setBusy(true);
    try {
      await api("PUT", "/api/trip/languages", { languages: LANGS.filter((l) => picked.includes(l)) });
      toast.success(t.settings.tripLanguagesSaved);
      setTimeout(() => location.reload(), 800);
    } catch {
      toast.error(t.settings.tripLanguagesFailed);
      setBusy(false);
    }
  };
  return (
    <SettingsGroup title={t.settings.tripLanguages} footer={t.settings.tripLanguagesFooter}>
      {/* Rows like every other setting (issue 65): a language's own name, and a switch. The last one on cannot be turned off. */}
      {LANGS.map((l) => (
        <div key={l} lang={l}>
          <SwitchRow label={nativeName(l)} checked={picked.includes(l)} disabled={busy || (picked.length === 1 && picked[0] === l)} onChange={(on) => setPicked((p) => (on ? [...p, l] : p.filter((v) => v !== l)))} />
        </div>
      ))}
      {!same && (
        <div className="flex min-h-14 items-center justify-end gap-2 px-3.5 py-2">
          <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => setPicked([...tripSettings().languages])}>
            {t.settings.tripLanguagesCancel}
          </button>
          <button type="button" className="btn btn-primary btn-sm" disabled={busy || picked.length === 0 || !people.online || people.readOnly} onClick={() => void save()}>
            {t.settings.tripLanguagesSave}
          </button>
        </div>
      )}
    </SettingsGroup>
  );
}

/**
 * An owner's switch for the assistant on this trip (roadmap G.11): on unless turned off, and offered only where the host has one.
 * Saved through PATCH /api/trip/settings; the app reloads after, because every page words itself for who does the work.
 */
function AssistantSetting() {
  const people = usePeople();
  const released = useSwitch("trip-assistant-choice");
  const [on, setOn] = useState(() => !tripSettings().assistantOff);
  const [busy, setBusy] = useState(false);
  if (!released || !people.me?.admin || !people.state?.triage?.assistant_offered) return null;
  const s = t.settings.assistant;
  const change = async (next: boolean) => {
    setBusy(true);
    setOn(next);
    try {
      installTripSettings(parseTripSettings(await api<TripSettingsRecord>("PATCH", "/api/trip/settings", { assistantOff: !next })));
      toast.success(s.saved);
      setTimeout(() => location.reload(), 800);
    } catch {
      setOn(!next);
      toast.error(s.failed);
      setBusy(false);
    }
  };
  return (
    <SettingsGroup title={s.title} footer={s.footer}>
      <SwitchRow label={s.label(ASSISTANT_DISPLAY_NAME)} checked={on} disabled={busy || !people.online || people.readOnly} onChange={(v) => void change(v)} />
    </SettingsGroup>
  );
}

/**
 * An owner's switch for unavailable hours (issue 73, decided 2026-12-09): off unless turned on, and asked when the trip is made.
 * Saved through PATCH /api/trip/settings (the one checked settings write); the app reloads after, because the trip's settings load
 * at start and every page that offers hours reads them. Turning it off keeps the hours already marked.
 */
function UnavailableHoursSetting() {
  const people = usePeople();
  const [on, setOn] = useState(() => hoursOn());
  const [busy, setBusy] = useState(false);
  if (!people.me?.admin) return null;
  const s = t.availability.setting;
  const change = async (next: boolean) => {
    setBusy(true);
    setOn(next);
    try {
      installTripSettings(parseTripSettings(await api<TripSettingsRecord>("PATCH", "/api/trip/settings", { unavailableHours: next })));
      toast.success(s.saved);
      setTimeout(() => location.reload(), 800);
    } catch {
      setOn(!next);
      toast.error(s.failed);
      setBusy(false);
    }
  };
  return (
    <SettingsGroup title={s.title} footer={s.footer}>
      <SwitchRow label={s.label} checked={on} disabled={busy || !people.online || people.readOnly} onChange={(v) => void change(v)} />
    </SettingsGroup>
  );
}

/**
 * The trip's currencies, and "Add a currency" (roadmap D.3) for the travelers who could add one before: it changes the list for
 * everyone, so it sits here and not beside one person's "Show prices in" (roadmap D.16, F11). Its dialog says the same.
 */
function TripCurrencies() {
  const people = usePeople();
  const { currencies } = useDisplayCurrency();
  return (
    <SettingsGroup title={t.settings.tripCurrencies} footer={t.settings.tripCurrenciesFooter}>
      <div className="flex min-h-14 flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3.5 py-2 text-sm">
        <span className="font-medium text-ink" data-testid="trip-currencies">
          {currencies.join(" · ")}
        </span>
        {canAddCurrency(people) && <AddCurrency />}
      </div>
    </SettingsGroup>
  );
}

/**
 * Travelers only (real family accounts are already in that view): open the app as family see it, on this device. The app
 * reloads into the preview, and a bar on every page says so and ends it (Shell, ViewAsFamilyBanner).
 */
function FamilyPreview() {
  const { viewer } = usePeople();
  if ((viewer?.role ?? "") !== "traveler") return null;
  return (
    <SettingsGroup label={t.settings.previewFamily} footer={t.settings.previewFamilyHint}>
      <SettingsAction className="justify-start! gap-3" onClick={() => setViewingAsFamily(true)}>
        <Eye size={18} className="shrink-0 text-ink-3" aria-hidden />
        <span className="min-w-0 flex-1 text-left">{t.settings.previewFamily}</span>
        <ChevronRight size={16} className="shrink-0 text-ink-3" aria-hidden />
      </SettingsAction>
    </SettingsGroup>
  );
}
