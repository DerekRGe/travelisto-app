import { useEffect, useState } from "react";
import { LookPreview } from "@/components/look/LookPreview";
import type { AdminLook, GalleryLook } from "@/shared/portal";
import { AdminGate, AdminHeading } from "./AdminPage";
import { ADMIN_CARD_TITLE, AdminSectionTitle } from "./AdminTitles";
import { portalApi } from "./api";
import { adminText, lookText } from "./text";

/** Admin → Looks (roadmap 4.2, U.5): the gallery's looks. */
export function AdminLooksPage() {
  const a = adminText().looks;
  return (
    <AdminGate>
      <div className="space-y-6">
        <AdminHeading title={a.title} lede={a.lede} />
        <GalleryAdmin />
      </div>
    </AdminGate>
  );
}

/**
 * The gallery's looks, each drawn as the new-trip form draws it (its mark and a slice of the app in its colours, P-F23): who saved
 * each and a way to remove the ones people saved. A built-in look has no button. Removing a look takes it
 * out of the gallery only: trips that were given a copy keep theirs.
 */
function GalleryAdmin() {
  const t = lookText().admin;
  const [looks, setLooks] = useState<AdminLook[] | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  /** The looks' colours, from the same list the new-trip form draws. A look it does not return is listed by name only. */
  const [themes, setThemes] = useState<Map<string, GalleryLook>>(new Map());
  const preview = lookText();
  useEffect(() => {
    portalApi.adminLooks().then(setLooks, () => setMessage(t.failed));
    portalApi.newTrip().then(
      (r) => setThemes(new Map(r.looks.map((l) => [l.id, l]))),
      () => {},
    );
  }, [t.failed]);
  const remove = async (l: AdminLook) => {
    try {
      await portalApi.removeLook(l.id);
      setLooks((all) => all?.filter((x) => x.id !== l.id) ?? null);
      setMessage(t.removed);
    } catch {
      setMessage(t.failed);
    }
  };
  return (
    <section aria-labelledby="looks-h">
      <AdminSectionTitle id="looks-h" aside={looks && t.count(looks.length)}>
        {t.heading}
      </AdminSectionTitle>
      {message && (
        <p role="status" className="mb-2 text-sm text-ink-2">
          {message}
        </p>
      )}
      <ul className="grid gap-3 sm:grid-cols-2">
        {looks?.map((l) => (
          <li key={l.id} data-look={l.id} className="card grid content-start gap-3 p-3">
            {themes.get(l.id)?.theme && <LookPreview theme={themes.get(l.id)!.theme} mode="light" text={preview} compact />}
            <div className="flex flex-wrap items-center gap-3">
            <div className="min-w-0 flex-1">
              <div className={`${ADMIN_CARD_TITLE} [overflow-wrap:anywhere]`}>{l.name}</div>
              <div className="text-meta text-ink-3 [overflow-wrap:anywhere]">{l.builtIn || !l.saved_by ? t.builtIn : t.addedBy(l.saved_by)}</div>
            </div>
            {!l.builtIn && (
              <button type="button" className="btn btn-secondary btn-sm" aria-label={t.remove(l.name)} onClick={() => void remove(l)}>
                {t.removeShort}
              </button>
            )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
