/**
 * "Pick from the shared catalogue" (roadmap 3.10), in the form of any place whose schema has `catalog_id`.
 *
 *   linked    the shared place (name, local name, a small photo with its credit) and Unlink; the form locks the fields the catalogue owns
 *   unlinked  "Find in the shared catalogue": a search box (by name, nearest first when the row has a position) with the places it finds
 *             as buttons, and, when nothing matches, "Add this place to the shared catalogue" after a confirm
 *
 * Nothing is searched until the person opens it. A search that cannot be made says so, and the form still saves. The form decides what
 * linking does to its values (lib/catalogue-picker.ts); this only shows the catalogue and reports what was chosen.
 */
import { useEffect, useReducer, useRef, useState } from "react";
import { t } from "@/i18n";
import { addPlace, failureOf, type Found, initialPicker, kindOfRow, loadPlace, type PlaceWithPhotos, pickerReducer, positionOf, publicFacts, searchCatalogue, whyNotAddable } from "@/lib/catalogue-picker";
import { photoUrl } from "@/lib/images";
import type { CatalogPlace } from "@/shared/catalogue";
import { catalogueMayHold } from "@/shared/plan/catalogue";
import type { ItemCollection } from "@/shared/plan/source";

export type LinkHow = "picked" | "added" | "existing";

export interface CataloguePickerProps {
  collection: ItemCollection;
  /** The form's values: the link, and the row's name and position (to search near, and to add). */
  values: Record<string, string>;
  disabled?: boolean;
  onLink: (place: CatalogPlace, how: LinkHow) => void;
  onUnlink: () => void;
}

const DEBOUNCE_MS = 300;

export function CataloguePicker({ collection, values, disabled, onLink, onUnlink }: CataloguePickerProps) {
  return (
    <section aria-labelledby="catalogue-picker-heading" className="grid min-w-0 gap-3 rounded-lg border border-line p-3">
      <h3 id="catalogue-picker-heading" className="label mb-0">
        {t.planEdit.catalogue.heading}
      </h3>
      {values.catalog_id ? <Linked id={values.catalog_id} disabled={disabled} onUnlink={onUnlink} /> : <Finder collection={collection} values={values} disabled={disabled} onLink={onLink} />}
    </section>
  );
}

// ---------- the place this row is linked to ----------

function Linked({ id, disabled, onUnlink }: { id: string; disabled?: boolean; onUnlink: () => void }) {
  const c = t.planEdit.catalogue;
  const [state, setState] = useState<{ status: "loading" } | { status: "ok"; data: PlaceWithPhotos } | { status: "gone" } | { status: "unavailable" }>({ status: "loading" });
  useEffect(() => {
    let live = true;
    setState({ status: "loading" });
    loadPlace(id).then(
      (data) => live && setState(data ? { status: "ok", data } : { status: "gone" }),
      () => live && setState({ status: "unavailable" }),
    );
    return () => {
      live = false;
    };
  }, [id]);

  const place = state.status === "ok" ? state.data.place : undefined;
  const photo = state.status === "ok" ? state.data.photos.find((p) => catalogueMayHold(p.permission)) : undefined;
  return (
    <div className="grid gap-2" data-testid="catalogue-linked">
      <p className="text-sm font-medium text-ink">{c.linkedTitle}</p>
      <div className="flex min-w-0 items-center gap-3">
        {photo ? <img src={photoUrl(photo.file, "t")} alt="" width={48} height={48} className="size-12 shrink-0 rounded-md object-cover" /> : null}
        <div className="min-w-0 flex-1">
          {place ? (
            <>
              <p className="truncate text-sm font-medium text-ink">{place.name_en}</p>
              {place.name_local && <p className="truncate text-sm text-ink-2">{place.name_local}</p>}
              {photo?.credit && (
                <p className="truncate text-meta text-ink-3">
                  {c.photoBy(photo.credit)}
                  {/* Its licence, linked to the licence text, wherever a credit is shown (roadmap O.9). */}
                  {photo.license && (
                    <>
                      {" · "}
                      {photo.license_url ? (
                        <a href={photo.license_url} target="_blank" rel="noreferrer" className="hit underline underline-offset-2">
                          {photo.license}
                        </a>
                      ) : (
                        photo.license
                      )}
                    </>
                  )}
                </p>
              )}
            </>
          ) : (
            <p className="text-sm text-ink-2" role={state.status === "loading" ? undefined : "status"}>
              {state.status === "gone" ? c.gone : state.status === "unavailable" ? c.unavailable : c.searching}
            </p>
          )}
        </div>
        <button type="button" className="btn btn-ghost btn-sm shrink-0" disabled={disabled} onClick={onUnlink}>
          {c.unlink}
        </button>
      </div>
      <p className="text-meta leading-snug text-ink-3">{c.linkedNote}</p>
    </div>
  );
}

// ---------- finding a place ----------

function Finder({ collection, values, disabled, onLink }: { collection: ItemCollection; values: Record<string, string>; disabled?: boolean; onLink: CataloguePickerProps["onLink"] }) {
  const c = t.planEdit.catalogue;
  const [st, dispatch] = useReducer(pickerReducer, initialPicker);
  const [tick, setTick] = useState(0);
  const seq = useRef(0);
  const kind = kindOfRow(collection, values);
  const near = positionOf(values);
  const nearKey = near ? `${near.lat},${near.lng}` : "";

  // One search per pause in typing; an answer to an older search is dropped.
  const first = st.results === undefined && !st.failure;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `near` is carried by nearKey, and `first` only picks the delay
  useEffect(() => {
    if (!st.open) return;
    const mine = ++seq.current;
    const timer = setTimeout(
      async () => {
        dispatch({ type: "searching" });
        try {
          const results = await searchCatalogue(st.query, { kind: st.anyKind ? undefined : kind, near });
          if (mine === seq.current) dispatch({ type: "found", results });
        } catch (e) {
          if (mine === seq.current) dispatch({ type: "failed", failure: failureOf(e) });
        }
      },
      first ? 0 : DEBOUNCE_MS,
    );
    return () => clearTimeout(timer);
  }, [st.open, st.query, st.anyKind, kind, nearKey, tick]);

  if (!st.open) {
    return (
      <div className="grid gap-2">
        <button type="button" className="btn btn-ghost justify-self-start" disabled={disabled} onClick={() => dispatch({ type: "open", query: values.name_en ?? "" })}>
          {c.find}
        </button>
        <p className="text-meta leading-snug text-ink-3">{c.useHelp}</p>
      </div>
    );
  }

  const facts = publicFacts(collection, values);
  const why = whyNotAddable(collection, values);
  const empty = st.results !== undefined && st.results.length === 0 && !st.searching && !st.failure;
  const status = st.searching ? c.searching : st.failure ? (st.failure === "offline" ? c.offline : c.failed) : st.results ? (st.results.length ? c.found(st.results.length) : c.none) : "";

  const add = async () => {
    if (!facts.ok) return;
    dispatch({ type: "adding" });
    try {
      const r = await addPlace(facts.place);
      dispatch({ type: "close" });
      onLink(r.place, r.existing ? "existing" : "added");
    } catch (e) {
      dispatch({ type: "add-failed", failure: failureOf(e) });
    }
  };

  return (
    <div className="grid gap-3">
      <div className="grid gap-1">
        <label htmlFor="catalogue-search" className="label mb-0">
          {c.searchLabel}
        </label>
        <input id="catalogue-search" type="search" className="field" autoComplete="off" value={st.query} disabled={disabled} onChange={(e) => dispatch({ type: "query", query: e.target.value })} />
      </div>
      <label className="inline-flex min-h-11 items-center gap-2 text-sm text-ink">
        <input type="checkbox" checked={st.anyKind} onChange={(e) => dispatch({ type: "anyKind", on: e.target.checked })} className="size-4" />
        {c.anyKind}
      </label>

      <p role="status" aria-live="polite" className="text-sm text-ink-2">
        {status}
      </p>
      {st.failure && (
        <button type="button" className="btn btn-ghost btn-sm justify-self-start" onClick={() => setTick((n) => n + 1)}>
          {t.common.retry}
        </button>
      )}

      {st.results && st.results.length > 0 && (
        <ul className="grid gap-2" aria-label={c.heading}>
          {st.results.map((p) => (
            <li key={p.id}>
              <Result place={p} disabled={disabled} onPick={() => (dispatch({ type: "close" }), onLink(p, "picked"))} />
            </li>
          ))}
        </ul>
      )}

      {empty && (
        <div className="grid gap-2">
          {why ? (
            <p className="text-sm text-ink-2">{why === "no-name" ? c.needsName : why === "no-position" ? c.needsPosition : c.notValid}</p>
          ) : st.confirming ? (
            <div role="group" aria-label={c.add} className="grid gap-2 rounded-lg bg-sunken p-3">
              <p className="text-sm text-ink">{c.confirm}</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" className="btn btn-primary" disabled={st.adding} onClick={() => void add()}>
                  {st.adding ? c.adding : c.confirmYes}
                </button>
                <button type="button" className="btn btn-ghost" disabled={st.adding} onClick={() => dispatch({ type: "cancel-confirm" })}>
                  {c.confirmNo}
                </button>
              </div>
            </div>
          ) : (
            <button type="button" className="btn btn-ghost justify-self-start" disabled={disabled} onClick={() => dispatch({ type: "confirm" })}>
              {c.add}
            </button>
          )}
          {st.addFailure && (
            <p role="alert" className="text-sm problem">
              {st.addFailure === "offline" ? c.addOffline : c.addFailed}
            </p>
          )}
        </div>
      )}

      <button type="button" className="btn btn-ghost btn-sm justify-self-start" onClick={() => dispatch({ type: "close" })}>
        {c.close}
      </button>
    </div>
  );
}

function Result({ place, disabled, onPick }: { place: Found; disabled?: boolean; onPick: () => void }) {
  const c = t.planEdit.catalogue;
  return (
    <button type="button" disabled={disabled} onClick={onPick} aria-label={c.use(place.name_en)} className="press flex min-h-11 w-full min-w-0 items-center gap-3 rounded-lg border border-line bg-paper p-2 text-left hover:border-accent">
      {place.photo ? <img src={photoUrl(place.photo.file, "t")} alt="" width={40} height={40} className="size-10 shrink-0 rounded-md object-cover" /> : null}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-ink">{place.name_en}</span>
        {place.name_local && <span className="block truncate text-sm text-ink-2">{place.name_local}</span>}
        {(place.address_local || place.locality) && <span className="block truncate text-meta text-ink-3">{place.address_local ?? place.locality}</span>}
        {place.photo?.credit && <span className="block truncate text-meta text-ink-3">{c.photoBy(place.photo.credit)}</span>}
      </span>
    </button>
  );
}
