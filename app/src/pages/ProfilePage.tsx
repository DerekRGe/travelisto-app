import { useSwitch } from "@/lib/switches";
import { EmptyState } from "@/components/EmptyState";
import { useCallback, useEffect, useId, useState } from "react";
import { FeatureScaffold } from "@/components/FeatureScaffold";
import { LoadError } from "@/components/LoadError";
import { NationalityField, ProfileFields, type ProfileSection } from "@/components/profile/ProfileFields";
import { SkeletonList } from "@/components/Skeleton";
import { StatusTabs } from "@/components/StatusTabs";
import { locale, t } from "@/i18n";
import { ApiError, api, request } from "@/lib/people-api";
import { ResourcesPanel } from "@/components/profile/Resources";
import { SourcesField } from "@/components/profile/Sources";
import { noAssistant } from "@/lib/assistant";
import { handProfile } from "@/lib/by-hand-profile";
import { usePeople } from "@/lib/people";
import { toast } from "@/lib/toast";
import { emptyProfileFields, type TripProfile, type TripProfileFields, type TripProfileResponse } from "@/shared/trip-profile";
import { tripSettings } from "@/shared/trip-settings";

/** The answers of a stored profile, without when and by whom it was saved: what PUT /api/trip/profile takes. */
const fieldsOf = (p: TripProfile | null): TripProfileFields => {
  if (!p) return emptyProfileFields();
  const { version: _v, updatedAt: _a, updatedBy: _b, ...fields } = p;
  return fields;
};

/** The page's named parts, one on screen at a time (roadmap D.13, O-F18): the profile's four sections, its dates and passports, its sites to search, and its links and files. */
type Part = ProfileSection | "when" | "sources" | "resources";
const PARTS: readonly Part[] = ["essentials", "interests", "style", "constraints", "when", "sources", "resources"];

/** Which part holds an answer, by its path: "Who drives" is asked with the style, the "big change" amount with the essentials. */
function partOf(path: string): Part {
  if (path.startsWith("essentials.driving")) return "style";
  const first = path.split(".")[0];
  if (first === "bigChange") return "essentials";
  if (first === "dateWindow" || first === "passports") return "when";
  return (PARTS as readonly string[]).includes(first) ? (first as Part) : "essentials";
}

/**
 * Trip profile (roadmap 5.5): what the group wants from the trip, as the setup form asked it. Owners change it here; travelers read it.
 * The routine and its skills read the same profile (GET /api/trip/profile, and the triage context). Saving sends the whole profile, which
 * the Worker checks with the shared schema (src/shared/trip-profile.ts); its field errors are shown beside the fields, and the page opens
 * the part that holds the first one.
 *
 * One part at a time, each a named section, and one Save for all of them that stays in view (roadmap D.13). Links and files are their own
 * part: each one is saved as it is added, so that part says so and needs no Save.
 */
export default function ProfilePage() {
  const people = usePeople();
  const byHand = noAssistant(people.state?.triage);
  const tx = byHand ? handProfile(t.profile, t.byHand.profile) : t.profile;
  const id = useId();
  const [loaded, setLoaded] = useState<TripProfileResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const [value, setValue] = useState<TripProfileFields>(emptyProfileFields);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const clear = useSwitch("clear-pages");
  const [part, setPart] = useState<Part>("essentials");

  const load = useCallback(async () => {
    setFailed(false);
    try {
      const r = await api<TripProfileResponse>("GET", "/api/trip/profile");
      setLoaded(r);
      setValue(fieldsOf(r.profile));
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const canEdit = Boolean(loaded?.canEdit) && people.online && !people.readOnly;
  const call = useCallback(
    <T,>(method: string, url: string, body?: unknown, raw?: { body: Blob; type: string }) => (raw ? request<T>(method, url, { raw: raw.body, headers: { "content-type": raw.type } }) : api<T>(method, url, body)),
    [],
  );
  const say = (code: string | undefined) => (code ? (tx.errors[code] ?? tx.errors.invalid) : undefined);
  const errorAt = (path: string) => say(errors[path]);
  const changed = Boolean(loaded) && JSON.stringify(value) !== JSON.stringify(fieldsOf(loaded?.profile ?? null));

  const save = async () => {
    setBusy(true);
    setErrors({});
    try {
      const r = await api<TripProfileResponse>("PUT", "/api/trip/profile", value);
      setLoaded(r);
      setValue(fieldsOf(r.profile));
      toast.success(tx.saved);
    } catch (e) {
      const fields = e instanceof ApiError ? (e.body as { fields?: Record<string, string> } | undefined)?.fields : undefined;
      if (fields) {
        setErrors(fields);
        const first = Object.keys(fields)[0];
        if (first) setPart(partOf(first));
        toast.error(tx.invalid);
      } else toast.error(tx.saveFailed);
    } finally {
      setBusy(false);
    }
  };

  const nameOf = (p: TripProfileFields["passports"][number]) => (p.person ? people.personName(p.person, p.name ?? undefined) : (p.name ?? ""));
  const passportLabel = (p: TripProfileFields["passports"][number]) => (p.person && p.person === people.myId ? tx.yourPassport : tx.passportOf(nameOf(p)));
  const missing = people.roster.filter((r) => r.id && !value.passports.some((p) => p.person === r.id));
  const partName = (p: Part) => (p === "when" ? tx.sections.datesPassports : p === "resources" ? tx.resources.title : p === "sources" ? tx.sources.title : tx.sections[p]);
  const h2 = "font-display text-xl font-medium text-ink";

  return (
    <FeatureScaffold group="profile" about={tx.lede}>
      {!loaded ? (
        failed ? (
          <LoadError message={tx.loadFailed} onRetry={() => void load()} />
        ) : (
          <SkeletonList rows={4} rowClassName="h-16" />
        )
      ) : clear && !loaded.profile && !loaded.canEdit ? (
        // Nothing to read and nothing they may fill in: say so, not a form of greyed-out boxes.
        <EmptyState compact title={tx.noProfile} />
      ) : (
        <div className="grid max-w-3xl gap-6">
          {!loaded.profile && <p className="text-ink-2">{tx.noProfile}</p>}
          {/* "Optional" said once, for every answer, instead of beside each label (O-F18). */}
          <p className="text-meta text-ink-3">{loaded.canEdit ? tx.optionalNote : tx.readOnly}</p>
          <StatusTabs<Part> tabs={PARTS.map((p) => ({ id: p, label: partName(p) }))} value={part} onChange={setPart} hideEmpty={false} label={tx.parts} dense />

          {part === "resources" ? (
            <ResourcesPanel text={tx} call={call} canAdd={people.online && !people.readOnly} canRemove={loaded.canEdit && people.online && !people.readOnly} notify={(ok, words) => (ok ? toast.success(words) : toast.error(words))} />
          ) : (
            <form
              className="grid gap-6"
              noValidate
              aria-label={partName(part)}
              onSubmit={(e) => {
                e.preventDefault();
                if (canEdit) void save();
              }}
            >
              {part === "when" ? (
                <>
                  <section className="grid gap-4" aria-labelledby={`${id}-dates`}>
                    <h2 id={`${id}-dates`} className={h2}>
                      {tx.sections.dates}
                    </h2>
                    <div className="grid gap-4 sm:grid-cols-2">
                      <div className="grid gap-1">
                        <label className="label" htmlFor={`${id}-early`}>
                          {tx.dateEarliest}
                        </label>
                        <input id={`${id}-early`} className="field" type="date" disabled={!canEdit} value={value.dateWindow?.earliest ?? ""} onChange={(e) => setValue({ ...value, dateWindow: e.target.value ? { earliest: e.target.value, latest: value.dateWindow?.latest ?? e.target.value, fixed: value.dateWindow?.fixed ?? false } : null })} />
                      </div>
                      <div className="grid gap-1">
                        <label className="label" htmlFor={`${id}-late`}>
                          {tx.dateLatest}
                        </label>
                        <input id={`${id}-late`} className="field" type="date" disabled={!canEdit || !value.dateWindow} min={value.dateWindow?.earliest} value={value.dateWindow?.latest ?? ""} onChange={(e) => value.dateWindow && setValue({ ...value, dateWindow: { ...value.dateWindow, latest: e.target.value } })} aria-invalid={Boolean(errorAt("dateWindow.latest"))} aria-describedby={errorAt("dateWindow.latest") ? `${id}-late-err` : undefined} />
                        {errorAt("dateWindow.latest") && (
                          <p id={`${id}-late-err`} role="alert" className="text-sm problem">
                            {errorAt("dateWindow.latest")}
                          </p>
                        )}
                      </div>
                    </div>
                    <label className="choice has-[:disabled]:cursor-default has-[:disabled]:opacity-60">
                      <input type="checkbox" disabled={!canEdit || !value.dateWindow} checked={Boolean(value.dateWindow?.fixed)} onChange={(e) => value.dateWindow && setValue({ ...value, dateWindow: { ...value.dateWindow, fixed: e.target.checked } })} />
                      <span>{tx.dateFixed}</span>
                    </label>
                  </section>

                  <section className="grid gap-4" aria-labelledby={`${id}-passports`}>
                    <h2 id={`${id}-passports`} className={h2}>
                      {tx.sections.passports}
                    </h2>
                    <p className="text-meta text-ink-3">{tx.passportsLede}</p>
                    {value.passports.map((p, i) => (
                      <NationalityField
                        key={p.person ?? `name:${p.name}`}
                        id={`${id}-pp${i}`}
                        label={passportLabel(p)}
                        value={p.nationalities}
                        onChange={(v) => setValue({ ...value, passports: v.length ? value.passports.map((x, j) => (j === i ? { ...x, nationalities: v } : x)) : value.passports.filter((_, j) => j !== i) })}
                        error={errorAt(`passports.${i}.nationalities`)}
                        text={tx}
                        locale={locale()}
                        disabled={!canEdit}
                      />
                    ))}
                    {canEdit &&
                      missing.map((r) => (
                        <NationalityField key={r.id} id={`${id}-pm${r.id}`} label={r.id === people.myId ? tx.yourPassport : tx.passportOf(r.name)} value={[]} onChange={(v) => v.length && setValue({ ...value, passports: [...value.passports, { person: r.id, name: null, nationalities: v }] })} text={tx} locale={locale()} />
                      ))}
                  </section>
                </>
              ) : part === "sources" ? (
                <SourcesField text={tx} value={value.sources} onChange={(sources) => setValue({ ...value, sources })} errorAt={errorAt} canEdit={canEdit} lookedAt={byHand ? undefined : loaded.sources_looked_at} />
              ) : (
                <ProfileFields text={tx} value={value} onChange={setValue} sections={[part]} errorAt={errorAt} currency={tripSettings().money.localCurrency} disabled={!canEdit} context={{ datesFixed: value.dateWindow ? value.dateWindow.fixed : undefined }} showAnswered />
              )}

              {canEdit && (
                <div className="sticky bottom-[calc(var(--tabbar-h)+env(safe-area-inset-bottom))] z-20 flex flex-wrap items-center justify-between gap-3 border-t border-line bg-paper/95 py-3 backdrop-blur lg:bottom-0" data-testid="profile-save-bar">
                  <p className="min-w-0 text-meta text-ink-3" role="status">
                    {changed ? tx.unsaved : tx.allSaved}
                  </p>
                  <button type="submit" className="btn btn-primary ml-auto" disabled={busy || !changed}>
                    {busy ? tx.saving : tx.save}
                  </button>
                </div>
              )}
            </form>
          )}
        </div>
      )}
    </FeatureScaffold>
  );
}
