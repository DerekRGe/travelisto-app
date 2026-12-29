import { Car, Copy, LocateFixed, Map as MapIcon, Navigation, X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { t } from "@/i18n";
import { iconOnly } from "@/components/ui/iconOnly";
import { amapUrl, appleMapsUrl, googleMapsUrl } from "@/lib/geo";
import { tripSettings } from "@/shared/trip-settings";
import { toast } from "@/lib/toast";
import { track } from "@/lib/track";
import { Dialog } from "./Dialog";
import { FullScreenDialog } from "./ui/FullScreenDialog";

/** What the sheet needs to know about a place. Any data row with name/zh/address/coords fits. */
export interface DirectionsTarget {
  name_en: string;
  name_local?: string;
  address_local?: string;
  lat?: number;
  lng?: number;
}

/** True when a Directions button would have anything to offer. */
export const hasDirections = (p: DirectionsTarget, canShowOnMap = false) =>
  (p.lat != null && p.lng != null) || !!p.address_local || !!p.name_local || canShowOnMap;

/**
 * One "Directions" sheet for any place: Show on map · Google Maps (or Amap 高德 abroad, MAP_APP) ·
 * Apple Maps · Copy address · Show driver (when places have local-script names, LOCAL_SCRIPT: a
 * full-screen card with the local name and address in large type, to hand a phone to a taxi driver).
 *
 *   const [open, setOpen] = useState(false);
 *   <button onClick={() => setOpen(true)}>Directions</button>
 *   <DirectionsSheet open={open} onClose={() => setOpen(false)} place={hotel} onShowOnMap={() => …} />
 */
export function DirectionsSheet({
  open,
  onClose,
  place,
  onShowOnMap,
}: {
  open: boolean;
  onClose: () => void;
  place: DirectionsTarget;
  /** Adds "Show on map" (e.g. switch the page to its map and select the pin). */
  onShowOnMap?: () => void;
}) {
  const [driver, setDriver] = useState(false);
  useEffect(() => {
    if (open) track("directions.open");
  }, [open]);
  useEffect(() => {
    if (!open) setDriver(false);
  }, [open]);

  const hasCoords = place.lat != null && place.lng != null;
  const mapName = [place.name_local, place.name_en].filter(Boolean).join(" ");
  const copyText = place.address_local ?? place.name_local;
  const copy = () => {
    if (!copyText) return;
    navigator.clipboard?.writeText(copyText).then(
      () => toast.success(place.address_local ? t.map.dir.addressCopied : t.map.dir.nameCopied),
      () => toast.error(t.map.dir.copyFailed),
    );
  };

  return (
    <>
      <Dialog open={open && !driver} onClose={onClose} title={t.map.dir.title}>
        <div className="mb-4">
          <div className="font-medium text-ink">{place.name_en}</div>
          {place.name_local && <div lang={tripSettings().localScript?.lang} className="zh text-ink-2">{place.name_local}</div>}
          {place.address_local && <div lang={tripSettings().localScript?.lang} className="zh mt-1 text-sm text-ink-3 [overflow-wrap:anywhere]">{place.address_local}</div>}
        </div>
        <ul className="-mx-2 grid gap-0.5">
          {onShowOnMap && hasCoords && (
            <SheetRow
              icon={<LocateFixed size={18} />}
              onClick={() => {
                onClose();
                onShowOnMap();
              }}
            >
              {t.map.dir.showOnMap}
            </SheetRow>
          )}
          {hasCoords && tripSettings().map.app === "amap" && (
            <SheetRow icon={<Navigation size={18} />} href={amapUrl(place.lat!, place.lng!, mapName)} hint={t.map.dir.amapHint}>
              {t.map.dir.openIn("Amap")} <span className="zh text-ink-3">高德</span>
            </SheetRow>
          )}
          {hasCoords && tripSettings().map.app === "google" && (
            <SheetRow icon={<Navigation size={18} />} href={googleMapsUrl(place.lat!, place.lng!)}>
              {t.map.dir.googleMaps}
            </SheetRow>
          )}
          {hasCoords && (
            <SheetRow icon={<MapIcon size={18} />} href={appleMapsUrl(place.lat!, place.lng!, mapName)}>
              {t.map.dir.appleMaps}
            </SheetRow>
          )}
          {copyText && (
            <SheetRow icon={<Copy size={18} />} onClick={copy}>
              {place.address_local ? t.map.dir.copyAddress : t.map.dir.copyName}
            </SheetRow>
          )}
          {copyText && (
            <SheetRow icon={<Car size={18} />} onClick={() => {
              track("driver.show");
              setDriver(true);
            }} hint={t.map.dir.showDriverHint}>
              {t.map.dir.showDriver}
            </SheetRow>
          )}
        </ul>
        {!hasCoords && !copyText && <p className="text-sm text-ink-3">{t.map.dir.noLocation}</p>}
      </Dialog>
      <DriverCard open={open && driver} onClose={onClose} place={place} />
    </>
  );
}

function SheetRow({ icon, children, hint, href, onClick }: { icon: ReactNode; children: ReactNode; hint?: string; href?: string; onClick?: () => void }) {
  const cls = "press flex min-h-12 w-full items-center gap-3 rounded-xl px-2 text-left text-copy text-ink transition-colors duration-(--motion-fast) hover:bg-sunken";
  const inner = (
    <>
      <span className="grid size-9 shrink-0 place-items-center rounded-full bg-sunken text-ink-2">{icon}</span>
      <span className="min-w-0 flex-1 font-medium">{children}</span>
      {hint && <span className="shrink-0 text-xs text-ink-3">{hint}</span>}
    </>
  );
  return (
    <li>
      {href ? (
        <a href={href} target="_blank" rel="noreferrer" className={cls}>
          {inner}
        </a>
      ) : (
        <button type="button" onClick={onClick} className={cls}>
          {inner}
        </button>
      )}
    </li>
  );
}

/**
 * Full-screen card for a taxi driver (or anyone who reads the place better than they hear it): the name and address,
 * as large as they fit. The local-script name when the trip has one (LOCAL_SCRIPT), else the English name; the
 * address only when the row has one. Also opened from the name-and-address block in an item's sheet.
 */
export function DriverCard({ open, onClose, place }: { open: boolean; onClose: () => void; place: DirectionsTarget }) {
  return (
    <FullScreenDialog
      open={open}
      onClose={onClose}
      label={t.map.dir.driverCard(place.name_en)}
      className="fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none border-0 bg-paper p-0 text-ink backdrop:bg-black/70"
    >
      {open && (
        <div className="flex h-full flex-col pr-[max(1.5rem,env(safe-area-inset-right))] pl-[max(1.5rem,env(safe-area-inset-left))] pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))]">
          <div className="flex items-center justify-between gap-3">
            <span lang={tripSettings().localScript?.lang} className="zh text-lg text-ink-3">{tripSettings().localScript?.driverPhrase ?? t.map.dir.takeMeHere}</span>
            <button type="button" onClick={onClose} className="btn btn-secondary size-12 rounded-full p-0" aria-label={t.common.close} title={t.common.close} {...iconOnly("close")}>
              <X size={24} />
            </button>
          </div>
          {/* Sized by the smaller screen side so it also fits a phone held sideways; a very long address scrolls. */}
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto py-3">
            <div className="my-auto grid gap-3">
              <p lang={place.name_local ? tripSettings().localScript?.lang : undefined} className="zh text-[length:min(13vw,13dvh,4.5rem)] leading-tight font-semibold [overflow-wrap:anywhere]">
                {place.name_local || place.name_en}
              </p>
              {place.address_local && <p lang={tripSettings().localScript?.lang} className="zh text-[length:min(8vw,8dvh,3rem)] leading-snug text-ink [overflow-wrap:anywhere]">{place.address_local}</p>}
            </div>
          </div>
          {/* With a local-script name, the English one underneath for us; otherwise the big name already is. */}
          {place.name_local && (
            <p className="text-sm text-ink-3">
              {place.name_en} · {t.map.dir.takeMeHere}
            </p>
          )}
        </div>
      )}
    </FullScreenDialog>
  );
}
