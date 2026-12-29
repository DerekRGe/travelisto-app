/**
 * Settings → Display & language (roadmap D.16): what this person sees, in two groups named for where each choice is kept.
 *
 *   Your account   Language. Saved to the account, so it follows the person to every device (family too).
 *   This device    Appearance (System / Light / Dark), the currency prices show in, and the phone's Add button. Kept in this
 *                  browser only (lib/theme.tsx, lib/currency.tsx, lib/add-button.ts).
 *
 * Each choice applies at once. The trip's own look, languages and currencies are everyone's, and sit under "This trip".
 */
import { useMemo } from "react";
import { LanguagePicker } from "@/components/ui/LanguagePicker";
import { Segmented } from "@/components/ui/Segmented";
import { SettingsGroup, SettingsRow, SwitchRow } from "@/components/ui/SettingsGroup";
import { t, useLang } from "@/i18n";
import { setShowAddButton, useShowAddButton } from "@/lib/add-button";
import { CurrencyToggle, currenciesWithoutRate, displayCurrencies, useDisplayCurrency, useShownCurrency } from "@/lib/currency";
import { saveLangToAccount, useLangSync } from "@/lib/lang-sync";
import { usePeople } from "@/lib/people";
import { useTheme } from "@/lib/theme";
import { ratesOf } from "@/shared/fx";
import { LANGS, type Lang } from "@/shared/languages";
import { tripSettings } from "@/shared/trip-settings";

export function DisplaySettings() {
  const { isFamily } = usePeople();
  return (
    <>
      {tripSettings().languages.length > 1 && <LanguageGroup />}
      <SettingsGroup title={t.settings.device} footer={t.settings.deviceFooter}>
        <AppearanceSetting />
        {!isFamily && <CurrencySetting />}
        {!isFamily && <AddButtonSetting />}
      </SettingsGroup>
    </>
  );
}

/**
 * English · Español. Changes the app at once, then saves to the account. A save that failed stays said, with "Try again",
 * until one goes through (lib/lang-sync.ts). A reload settles it the other way: the app then follows the account (i18n, useAccountLang).
 */
function LanguageGroup() {
  const { lang, setLang } = useLang();
  const people = usePeople();
  const sync = useLangSync();
  const offered = tripSettings().languages;
  const save = (l: Lang) => {
    if (people.viewer) void saveLangToAccount(l, people.saveLang);
  };
  const pick = (l: Lang) => {
    if (l === lang) return;
    setLang(l);
    save(l);
  };
  return (
    <SettingsGroup title={t.settings.account} footer={sync === "saving" ? <span role="status">{t.settings.languageSync.saving}</span> : t.settings.accountFooter}>
      <SettingsRow label={t.settings.language}>
        <LanguagePicker label={t.settings.language} value={lang} onChange={pick} langs={LANGS.filter((l) => offered.includes(l))} />
      </SettingsRow>
      {sync === "failed" && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-3.5 py-2.5 text-sm" data-testid="language-unsaved">
          <p className="problem min-w-0">{t.settings.languageSync.failed}</p>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => save(lang)}>
            {t.common.retry}
          </button>
        </div>
      )}
    </SettingsGroup>
  );
}

/** System / Light / Dark as a visible three-way choice (the sidebar's icon still cycles). Not the trip's look, which is everyone's. */
function AppearanceSetting() {
  const { mode, setMode } = useTheme();
  return (
    <SettingsRow label={t.settings.appearance}>
      <Segmented label={t.settings.appearance} value={mode} onChange={setMode} options={(["system", "light", "dark"] as const).map((m) => ({ id: m, label: t.shell.themeNames[m] }))} />
    </SettingsRow>
  );
}

/** "Show prices in" one of the trip's currencies: this person's choice, used on every page. Adding a currency is the trip's (This trip). */
function CurrencySetting() {
  const { currencies } = useDisplayCurrency();
  const shown = useShownCurrency();
  const latest = usePeople().state?.fx_latest;
  const rates = useMemo(() => ({ rates: ratesOf(latest) }), [latest]);
  const missing = currenciesWithoutRate(rates, currencies);
  // One line under the name: which currencies cannot be shown yet, else where a converted price comes from.
  const hint = missing.length > 0 ? t.money.currencies.noRate(missing.join(", "), missing.length) : shown === tripSettings().money.localCurrency ? undefined : t.settings.pricesHint;
  return (
    <SettingsRow label={t.money.showPricesIn} hint={hint}>
      {displayCurrencies(rates, currencies).length > 1 ? <CurrencyToggle bare /> : <span className="text-ink-2" data-testid="currency-only">{shown}</span>}
    </SettingsRow>
  );
}

/** Travelers: the round Add button in the phone's header can be switched off. The laptop sidebar's Add is not affected. */
function AddButtonSetting() {
  const show = useShowAddButton();
  return <SwitchRow label={t.settings.showAddButton} hint={t.settings.showAddButtonHint} checked={show} onChange={setShowAddButton} />;
}
