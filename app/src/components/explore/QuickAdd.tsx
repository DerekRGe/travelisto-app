import clsx from "clsx";
import { Plus } from "lucide-react";
import { type FormEvent, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Link } from "react-router";
import { navForGroup } from "@/app/nav";
import { Dialog, DialogCancel, focusInvalid } from "@/components/Dialog";
import { SkeletonList } from "@/components/Skeleton";
import { t } from "@/i18n";
import { useContent } from "@/lib/content";
import { tripToday } from "@/lib/dates";
import { usePeople } from "@/lib/people";
import { api } from "@/lib/people-api";
import { useDraft } from "@/lib/plan-draft";
import { takenIds } from "@/lib/plan-names";
import { closeQuickAddRequest, getQuickAddRequest, requestQuickAdd, subscribeQuickAddRequest } from "@/lib/quick-add-dialog";
import { refusalOf, usePlanWrite } from "@/lib/plan-writes";
import { buildQuickRow, findDuplicate, groupOfCollection, kindOfCollection, linkState, outcomeOf, QUICK_COLLECTIONS, type QuickCollection, quickCities } from "@/lib/quick-add";
import { itemHref } from "@/lib/items";
import { toast } from "@/lib/toast";
import { type MapLinkAnswer, readMapLink } from "@/shared/map-link";

/**
 * The quick add: a button on the Explore pages that opens ONE form for every kind of option. The kind is chosen in the form (the
 * page it was opened from is only the first choice), with a name, a city and, optionally, a map link that puts it on the map.
 * The row goes into the plan's draft as an idea, through the write queue like every plan edit (lib/quick-add.ts), and the group sees
 * it in its Explore list at once (src/shared/explore-added.ts). A name the city already has is pointed out, with a way to open it
 * when it is in Explore; a match that is only in the draft (someone's unpublished edit) is said to be there, with nothing to open.
 * Only someone who may write gets the form, from either way in: the form reads the plan's draft, and its save is a plan write.
 */
/** Opens the same form from anywhere (the capture sheet); the host is mounted once in the shell. */
export function openQuickAdd(): void {
  requestQuickAdd();
}

/** Mount once near the app root. */
export function QuickAddDialogHost() {
  const people = usePeople();
  const req = useSyncExternalStore(subscribeQuickAddRequest, getQuickAddRequest, getQuickAddRequest);
  // A request from someone who cannot write (an old entry point, or the right was lost while it waited) is dropped, not kept for later.
  const refused = !!req && people.readOnly;
  useEffect(() => {
    if (refused && req) closeQuickAddRequest(req.nonce);
  }, [refused, req]);
  if (!req || refused) return null;
  return <QuickAddDialog key={req.nonce} open onClose={() => closeQuickAddRequest(req.nonce)} />;
}

export function QuickAddButton({ collection }: { collection?: QuickCollection }) {
  const people = usePeople();
  const [open, setOpen] = useState(false);
  const [round, setRound] = useState(0);
  if (people.readOnly) return null;
  return (
    <>
      <button
        type="button"
        className="btn btn-primary"
        aria-label={t.explore.quickAdd.openLabel}
        onClick={() => {
          setRound((n) => n + 1);
          setOpen(true);
        }}
      >
        <Plus size={16} aria-hidden />
        {t.explore.quickAdd.open}
      </button>
      <QuickAddDialog key={round} open={open} onClose={() => setOpen(false)} collection={collection} />
    </>
  );
}

function QuickAddDialog({ open, onClose, collection }: { open: boolean; onClose: () => void; collection?: QuickCollection }) {
  const w = t.explore.quickAdd;
  const people = usePeople();
  const write = usePlanWrite();
  const { data, status, reload } = useDraft();
  const uid = useId();
  const nameRef = useRef<HTMLInputElement>(null);
  const cityRef = useRef<HTMLSelectElement>(null);
  const cities = useMemo(() => (data ? quickCities(data.source.items.destinations.rows) : []), [data]);
  const taken = useMemo(() => (data ? takenIds(data.source) : new Set<string>()), [data]);
  const [coll, setColl] = useState<QuickCollection>(collection ?? QUICK_COLLECTIONS[0]);
  const [name, setName] = useState("");
  const [city, setCity] = useState("");
  const [mapLink, setMapLink] = useState("");
  const [errors, setErrors] = useState<{ name?: string; city?: string; general?: string }>({});
  const [busy, setBusy] = useState(false);
  // One city: no choice to make.
  const chosenCity = city || (cities.length === 1 ? cities[0].slug : "");
  // The same name in that city is probably the same place: say so and offer it, but the person may still add theirs.
  const duplicate = useMemo(() => (data ? findDuplicate(data.source.items, coll, chosenCity, name) : null), [data, coll, chosenCity, name]);
  // The match is read from the draft, which may hold a row Explore does not show yet (another person's unpublished edit): only a row
  // in the plan this person is shown (its hand-added options included) can be opened.
  const shown = useContent().data;
  const duplicateShown = !!duplicate && !!shown && QUICK_COLLECTIONS.some((c) => (shown[c] ?? []).some((r) => r.id === duplicate.id));
  const state = linkState(mapLink);
  const hint = state === "found" ? w.linkFound : state === "short" ? w.linkShort : state === "none" ? w.linkNone : "";

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    // Asked again here: the button is disabled for someone who cannot write, but a form can be submitted without it.
    if (busy || !data || people.readOnly) return;
    const found = { name: name.trim() ? undefined : w.nameRequired, city: chosenCity ? undefined : w.cityRequired };
    if (found.name || found.city) {
      setErrors(found);
      focusInvalid(found.name ? nameRef.current : cityRef.current);
      return;
    }
    setErrors({});
    setBusy(true);
    try {
      // The link says where it is, or (a short link) the Worker follows it to find out. Never a reason not to save.
      let point = readMapLink(mapLink);
      if (!point && linkState(mapLink) === "short" && people.online) {
        const found = await api<MapLinkAnswer>("POST", "/api/map-link", { link: mapLink.trim() }).catch(() => null);
        if (found?.ok && found.lat !== undefined && found.lng !== undefined) point = { lat: found.lat, lng: found.lng, from: found.from ?? "other" };
      }
      const { coll: c, key, row } = buildQuickRow({ collection: coll, name, city: chosenCity, mapLink, point, me: people.myId, today: tripToday(), taken });
      const done = await write({ type: "put", coll: c, key, row, quickAdd: `quick-add:${crypto.randomUUID()}` });
      const outcome = outcomeOf(mapLink, point);
      toast.success(done.queued ? t.planEdit.form.savedOnPhone : outcome === "plotted" ? w.addedPlotted : outcome === "not-plotted" ? w.addedNotPlotted : w.added);
      onClose();
    } catch (err) {
      const r = refusalOf(err);
      setErrors({ general: r ? [w.failed, ...(r.problems.length ? r.problems : [r.message])].join(" ") : w.failed });
      reload();
    } finally {
      setBusy(false);
    }
  };

  const ready = status === "ready" && !!data;
  const empty = ready && cities.length === 0;
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={w.title}
      dirty={!!(name.trim() || mapLink.trim())}
      footer={
        <>
          <DialogCancel />
          <button type="submit" form={`${uid}-form`} className="btn btn-primary" disabled={busy || !ready || empty || people.readOnly}>
            {busy ? w.adding : duplicate ? w.addAnyway : w.submit}
          </button>
        </>
      }
    >
      <form id={`${uid}-form`} onSubmit={submit} noValidate className="grid gap-4 pt-1">
        <p className="text-meta leading-snug text-ink-3">{w.lede}</p>
        {status === "error" && !data ? (
          <p role="alert" className="text-sm problem">
            {w.loadFailed}
          </p>
        ) : !data ? (
          <SkeletonList rows={3} rowClassName="h-12" />
        ) : empty ? (
          <p role="alert" className="text-sm problem">
            {w.noCities}
          </p>
        ) : (
          <>
            <div className="grid gap-1">
              <label htmlFor={`${uid}-type`} className="label mb-0">
                {w.type}
              </label>
              <select id={`${uid}-type`} className="field" value={coll} onChange={(e) => setColl(e.target.value as QuickCollection)}>
                {QUICK_COLLECTIONS.map((c) => (
                  <option key={c} value={c}>
                    {navForGroup(groupOfCollection(c))?.label ?? c}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid gap-1">
              <label htmlFor={`${uid}-name`} className="label mb-0">
                {w.name}
              </label>
              <input
                ref={nameRef}
                id={`${uid}-name`}
                className="field"
                type="text"
                autoComplete="off"
                autoFocus
                placeholder={w.namePlaceholder}
                value={name}
                onChange={(e) => setName(e.target.value)}
                aria-invalid={errors.name ? true : undefined}
                aria-describedby={errors.name ? `${uid}-name-err` : undefined}
              />
              {errors.name && (
                <p id={`${uid}-name-err`} role="alert" className="text-sm problem">
                  {errors.name}
                </p>
              )}
            </div>
            <div className="grid gap-1">
              <label htmlFor={`${uid}-city`} className="label mb-0">
                {w.city}
              </label>
              <select
                ref={cityRef}
                id={`${uid}-city`}
                className="field"
                value={chosenCity}
                onChange={(e) => setCity(e.target.value)}
                aria-invalid={errors.city ? true : undefined}
                aria-describedby={errors.city ? `${uid}-city-err` : undefined}
              >
                <option value="">{w.chooseCity}</option>
                {cities.map((c) => (
                  <option key={c.slug} value={c.slug}>
                    {c.name}
                  </option>
                ))}
              </select>
              {errors.city && (
                <p id={`${uid}-city-err`} role="alert" className="text-sm problem">
                  {errors.city}
                </p>
              )}
            </div>
            {duplicate && (
              <p role="status" className="rounded-lg bg-highlight-soft px-3 py-2 text-sm leading-snug text-ink-2">
                {duplicateShown ? (
                  <>
                    {w.duplicate(duplicate.name)}{" "}
                    {/* Not while a save is on its way: leaving then would close the form under it and hide what it answers. */}
                    <Link
                      to={itemHref(kindOfCollection(duplicate.collection), duplicate.id)}
                      aria-disabled={busy || undefined}
                      tabIndex={busy ? -1 : undefined}
                      onClick={(e) => (busy ? e.preventDefault() : onClose())}
                      className={clsx("hit font-medium text-ink underline decoration-line-strong underline-offset-2", busy && "pointer-events-none opacity-60")}
                    >
                      {w.openExisting}
                    </Link>
                  </>
                ) : (
                  w.duplicateInDraft(duplicate.name)
                )}
              </p>
            )}
            <div className="grid gap-1">
              <label htmlFor={`${uid}-link`} className="label mb-0">
                {w.mapLink}
              </label>
              <input id={`${uid}-link`} className="field" type="text" inputMode="url" autoComplete="off" autoCapitalize="off" spellCheck={false} placeholder={w.mapLinkPlaceholder} value={mapLink} onChange={(e) => setMapLink(e.target.value)} aria-describedby={hint ? `${uid}-link-hint` : undefined} />
              {hint && (
                <p id={`${uid}-link-hint`} className="text-meta leading-snug text-ink-3">
                  {hint}
                </p>
              )}
            </div>
            {errors.general && (
              <p role="alert" className="text-sm problem">
                {errors.general}
              </p>
            )}
          </>
        )}
      </form>
    </Dialog>
  );
}
