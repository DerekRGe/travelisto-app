import { useCallback, useEffect, useId, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { CATALOGUE_KINDS, type CatalogPhoto } from "@/shared/catalogue";
import { IMAGE_PERMISSION } from "@/shared/schema";
import { FORM_FIELDS, PHOTO_FIELDS, formOf, inputOf, photoFormOf, photoInputOf, type FormField, type PhotoField, type PhotoForm, type PlaceForm } from "./catalogue-form";
import { AdminHeading } from "./AdminPage";
import { ADMIN_CARD_TITLE } from "./AdminTitles";
import { isAdmin, usePortal } from "./PortalApp";
import { ApiError, portalApi, type CatalogueHit } from "./api";
import { catalogueText, text } from "./text";

/**
 * The shared place catalogue (roadmap 3.16): search it, change a place's facts, correct or detach a photo's record, delete a place. Shown only to
 * an account with `platform.admin`, like the admin page it hangs from; the Worker checks the grant on every call under /api/admin/, so the
 * page hiding itself from others is a courtesy, not the lock. A photo is never added here: its bytes and first permission record come from the operator.
 */
export function CataloguePage() {
  const { state, reload } = usePortal();
  const t = catalogueText();
  if (state.status === "loading") return <p role="status" className="py-10 text-center text-ink-3">{text().portal.loading}</p>;
  if (state.status === "failed" || !isAdmin(state.data))
    return (
      <div className="mx-auto max-w-md space-y-4 py-10 text-center">
        <p role="alert" className={state.status === "failed" ? "problem justify-center" : "text-ink-2"}>{state.status === "failed" ? t.loadFailed : t.forbidden}</p>
        {state.status === "failed" && (
          <button type="button" className="btn btn-primary mr-2" onClick={reload}>
            {t.retry}
          </button>
        )}
        <Link to="/" className="btn btn-secondary">
          {text().admin.back}
        </Link>
      </div>
    );
  return <Catalogue />;
}

function Catalogue() {
  const t = catalogueText();
  const uid = useId();
  const [q, setQ] = useState("");
  const [kind, setKind] = useState("");
  const [places, setPlaces] = useState<CatalogueHit[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const search = useCallback((query: string, k: string) => {
    setFailed(false);
    portalApi.catalogueSearch(query, k).then(setPlaces, () => setFailed(true));
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the first list is loaded once; after that a search runs when it is asked for
  useEffect(() => search("", ""), []);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setMessage(null);
    search(q, kind);
  };
  const changed = (hit: CatalogueHit) => setPlaces((all) => all?.map((p) => (p.id === hit.id ? hit : p)) ?? null);
  const gone = (id: string) => {
    setPlaces((all) => all?.filter((p) => p.id !== id) ?? null);
    setOpen(null);
    setMessage(t.deleted);
  };

  return (
    <div className="space-y-6">
      <AdminHeading title={t.title} lede={t.lede} />
      <form onSubmit={submit} role="search" className="flex flex-wrap items-end gap-3">
        <div className="min-w-48 flex-1">
          <label className="label" htmlFor={`${uid}-q`}>{t.searchLabel}</label>
          <input id={`${uid}-q`} className="field" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" />
        </div>
        <div>
          <label className="label" htmlFor={`${uid}-kind`}>{t.kindLabel}</label>
          <select id={`${uid}-kind`} className="field" value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="">{t.anyKind}</option>
            {CATALOGUE_KINDS.map((k) => (
              <option key={k} value={k}>{t.kinds[k]}</option>
            ))}
          </select>
        </div>
        <button type="submit" className="btn btn-primary">{t.search}</button>
      </form>
      {failed && (
        <div role="alert" className="problem-box flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <p className="text-sm problem">{t.loadFailed}</p>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => search(q, kind)}>
            {t.retry}
          </button>
        </div>
      )}
      {message && <p role="status" className="text-sm text-ink-2">{message}</p>}
      {places && (
        <section aria-label={t.title}>
          <p className="mb-2 text-sm text-ink-3">{t.count(places.length)}</p>
          {places.length === 0 ? (
            <p className="text-sm text-ink-2">{t.none}</p>
          ) : (
            <ul className="grid gap-2">
              {places.map((p) => (
                <PlaceRow key={p.id} hit={p} open={open === p.id} onToggle={() => setOpen(open === p.id ? null : p.id)} onChanged={changed} onGone={() => gone(p.id)} />
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}

function PlaceRow({ hit, open, onToggle, onChanged, onGone }: { hit: CatalogueHit; open: boolean; onToggle: () => void; onChanged: (h: CatalogueHit) => void; onGone: () => void }) {
  const t = catalogueText();
  const panel = useId();
  return (
    <li data-place={hit.id} className="card p-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1">
          <div className={`${ADMIN_CARD_TITLE} [overflow-wrap:anywhere]`}>{hit.name_en}</div>
          <div className="text-meta text-ink-3 [overflow-wrap:anywhere]">
            {[t.kinds[hit.kind], hit.locality, hit.country, hit.photo ? t.hasPhoto : null].filter(Boolean).join(" · ")}
          </div>
        </div>
        <button type="button" className="btn btn-secondary btn-sm" aria-expanded={open} aria-controls={panel} aria-label={t.editPlace(hit.name_en)} onClick={onToggle}>
          {open ? t.close : t.edit}
        </button>
      </div>
      {open && <PlaceEditor id={panel} hit={hit} onChanged={onChanged} onGone={onGone} />}
    </li>
  );
}

function PlaceEditor({ id, hit, onChanged, onGone }: { id: string; hit: CatalogueHit; onChanged: (h: CatalogueHit) => void; onGone: () => void }) {
  const t = catalogueText();
  const uid = useId();
  const [form, setForm] = useState<PlaceForm>(() => formOf(hit));
  const [errors, setErrors] = useState<Partial<Record<FormField, true>>>({});
  const [photos, setPhotos] = useState<CatalogPhoto[] | null>(null);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<"delete" | string | null>(null);
  const [editingRecord, setEditingRecord] = useState<string | null>(null);

  useEffect(() => {
    portalApi.cataloguePlace(hit.id).then(
      (r) => {
        setForm(formOf(r.place));
        setPhotos(r.photos);
      },
      () => setMessage({ kind: "error", text: t.loadFailed }),
    );
  }, [hit.id, t.loadFailed]);

  const fail = (e: unknown) => setMessage({ kind: "error", text: e instanceof ApiError && e.status === 403 ? t.forbidden : t.failed });
  const save = async (e: FormEvent) => {
    e.preventDefault();
    const r = inputOf(form);
    if ("errors" in r) {
      setErrors(r.errors);
      setMessage(null);
      return;
    }
    setErrors({});
    setBusy(true);
    setMessage(null);
    try {
      const place = await portalApi.catalogueSave(hit.id, r.input);
      onChanged({ ...place, photo: hit.photo });
      setMessage({ kind: "ok", text: t.saved });
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    setBusy(true);
    try {
      await portalApi.catalogueDelete(hit.id);
      onGone();
    } catch (err) {
      fail(err);
      setConfirm(null);
      setBusy(false);
    }
  };
  const detach = async (file: string) => {
    setBusy(true);
    setMessage(null);
    try {
      await portalApi.catalogueDetach(hit.id, file);
      setPhotos((all) => all?.filter((p) => p.file !== file) ?? null);
      setMessage({ kind: "ok", text: t.detached });
    } catch (err) {
      fail(err);
    } finally {
      setConfirm(null);
      setBusy(false);
    }
  };
  const recordSaved = (photo: CatalogPhoto) => {
    setPhotos((all) => all?.map((p) => (p.file === photo.file ? photo : p)) ?? null);
    setEditingRecord(null);
    setMessage({ kind: "ok", text: t.recordSaved });
  };
  const set = (k: keyof PlaceForm, v: string) => setForm((f) => ({ ...f, [k]: v }) as PlaceForm);

  return (
    <div id={id} className="mt-3 grid gap-4 border-t border-line pt-3">
      <form onSubmit={save} noValidate className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor={`${uid}-kind`}>{t.kindLabel}</label>
          <select id={`${uid}-kind`} className="field" value={form.kind} onChange={(e) => set("kind", e.target.value)}>
            {CATALOGUE_KINDS.map((k) => (
              <option key={k} value={k}>{t.kinds[k]}</option>
            ))}
          </select>
        </div>
        {FORM_FIELDS.map((f) => (
          <div key={f}>
            <label className="label" htmlFor={`${uid}-${f}`}>{t.fields[f]}</label>
            <input
              id={`${uid}-${f}`}
              className="field"
              value={form[f]}
              inputMode={f === "lat" || f === "lng" || f === "visit_minutes" ? "decimal" : undefined}
              aria-invalid={errors[f] ? true : undefined}
              aria-describedby={errors[f] ? `${uid}-${f}-err` : undefined}
              onChange={(e) => set(f, e.target.value)}
              autoComplete="off"
            />
            {errors[f] && (
              <p id={`${uid}-${f}-err`} role="alert" className="mt-1 text-xs problem">
                {t.invalid[f as keyof typeof t.invalid]}
              </p>
            )}
          </div>
        ))}
        <div className="flex items-center gap-3 sm:col-span-2">
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>{busy ? t.saving : t.save}</button>
          {message && (
            <p role={message.kind === "error" ? "alert" : "status"} className={message.kind === "error" ? "text-sm problem" : "text-sm text-ink-2"}>
              {message.text}
            </p>
          )}
        </div>
      </form>

      <section aria-label={t.photosHeading}>
        <h3 className={ADMIN_CARD_TITLE}>{t.photosHeading}</h3>
        <p className="mb-2 text-meta text-ink-3">{t.photoNote}</p>
        {photos && photos.length === 0 && <p className="text-sm text-ink-2">{t.noPhotos}</p>}
        <ul className="grid gap-2">
          {photos?.map((p) => (
            <li key={p.file} data-photo={p.file} className="rounded-xl bg-sunken p-3">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <div className="min-w-0 flex-1 text-sm">
                  <div className="font-medium text-ink [overflow-wrap:anywhere]">{p.credit ?? p.title ?? p.file}</div>
                  <div className="text-meta text-ink-3 [overflow-wrap:anywhere]">
                    {t.permission[p.permission] ?? p.permission}
                    {/* The licence links to its text, as everywhere a photo's credit is shown (roadmap O.9). */}
                    {p.license && (
                      <>
                        {" · "}
                        {p.license_url ? (
                          <a href={p.license_url} target="_blank" rel="noreferrer" className="hit underline underline-offset-2">
                            {p.license}
                          </a>
                        ) : (
                          p.license
                        )}
                      </>
                    )}
                    {p.checked_on && ` · ${t.checkedOn(p.checked_on)}`}
                  </div>
                  {p.source_url && (
                    <a href={p.source_url} target="_blank" rel="noreferrer" className="hit text-meta underline underline-offset-2">
                      {t.source}
                    </a>
                  )}
                </div>
                {confirm !== p.file && editingRecord !== p.file && (
                  <>
                    <button type="button" className="btn btn-secondary btn-sm" disabled={busy} aria-label={t.editRecordLabel(p.file)} onClick={() => setEditingRecord(p.file)}>
                      {t.editRecord}
                    </button>
                    <button type="button" className="btn btn-secondary btn-sm" disabled={busy} aria-label={t.detachLabel(p.file)} onClick={() => setConfirm(p.file)}>
                      {t.detach}
                    </button>
                  </>
                )}
              </div>
              {editingRecord === p.file && <PhotoRecordEditor photo={p} onSaved={recordSaved} onCancel={() => setEditingRecord(null)} onError={(e) => fail(e)} />}
              {confirm === p.file && (
                <div role="group" aria-label={t.confirmDetach} className="mt-2">
                  <p className="text-meta text-ink-2">{t.confirmDetach}</p>
                  <div className="mt-2 flex gap-2">
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => setConfirm(null)} disabled={busy}>{t.cancel}</button>
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => void detach(p.file)} disabled={busy}>{t.detach}</button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      </section>

      <div>
        {confirm !== "delete" ? (
          <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => setConfirm("delete")}>
            {t.delete}
          </button>
        ) : (
          <div role="group" aria-label={t.confirmDelete(hit.name_en)} className="rounded-xl bg-sunken p-3">
            <p className="text-sm font-medium text-ink">{t.confirmDelete(hit.name_en)}</p>
            <p className="mt-0.5 text-meta text-ink-2">{t.confirmDeleteBody}</p>
            <div className="mt-2 flex gap-2">
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setConfirm(null)} disabled={busy}>{t.cancel}</button>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => void remove()} disabled={busy}>{t.delete}</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/** One photo's credit and permission record, as a form. It is sent only when the shared schema accepts it (the Worker checks it again). */
function PhotoRecordEditor({ photo, onSaved, onCancel, onError }: { photo: CatalogPhoto; onSaved: (p: CatalogPhoto) => void; onCancel: () => void; onError: (e: unknown) => void }) {
  const t = catalogueText();
  const uid = useId();
  const [form, setForm] = useState<PhotoForm>(() => photoFormOf(photo));
  const [errors, setErrors] = useState<Partial<Record<PhotoField, true>>>({});
  const [busy, setBusy] = useState(false);
  const set = (k: keyof PhotoForm, v: string) => setForm((f) => ({ ...f, [k]: v }) as PhotoForm);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const r = photoInputOf(form, photo);
    if ("errors" in r) {
      setErrors(r.errors);
      return;
    }
    setErrors({});
    setBusy(true);
    try {
      onSaved(await portalApi.catalogueSavePhoto(photo.file, r.input));
    } catch (err) {
      onError(err);
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} noValidate aria-label={t.editRecordLabel(photo.file)} className="mt-3 grid gap-3 sm:grid-cols-2">
      <div>
        <label className="label" htmlFor={`${uid}-permission`}>{t.permissionLabel}</label>
        <select id={`${uid}-permission`} className="field" value={form.permission} onChange={(e) => set("permission", e.target.value)}>
          {IMAGE_PERMISSION.map((k) => (
            <option key={k} value={k}>{t.permission[k]}</option>
          ))}
        </select>
      </div>
      {PHOTO_FIELDS.map((f) => (
        <div key={f}>
          <label className="label" htmlFor={`${uid}-${f}`}>{t.recordFields[f]}</label>
          <input
            id={`${uid}-${f}`}
            className="field"
            value={form[f]}
            aria-invalid={errors[f] ? true : undefined}
            aria-describedby={errors[f] ? `${uid}-${f}-err` : undefined}
            onChange={(e) => set(f, e.target.value)}
            autoComplete="off"
          />
          {errors[f] && (
            <p id={`${uid}-${f}-err`} role="alert" className="mt-1 text-xs problem">
              {t.recordInvalid}
            </p>
          )}
        </div>
      ))}
      <p className="text-meta text-ink-3 sm:col-span-2">{t.recordNote}</p>
      <div className="flex gap-2 sm:col-span-2">
        <button type="button" className="btn btn-secondary btn-sm" onClick={onCancel} disabled={busy}>{t.cancel}</button>
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>{busy ? t.saving : t.save}</button>
      </div>
    </form>
  );
}
