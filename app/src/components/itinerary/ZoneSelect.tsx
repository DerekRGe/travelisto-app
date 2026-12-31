/**
 * The calendar's time zone selector (issue 98): which zone's clock the flights are drawn on. One compact control for the bar above
 * the grid (issue 101): a small button that says it is for the flights and shows the chosen zone's short name ("Flights: NZDT"), with a native select laid invisibly over it so
 * a phone opens its own picker and a keyboard and a screen reader get a labelled combobox. The select lists the device's own zone
 * first (choosing it goes back to the device's zone), then the zones this trip uses, then every zone the browser knows. The select is
 * 44px high where the button is 32.
 */
import { ChevronDown, Plane } from "lucide-react";
import { t } from "@/i18n";
import { zoneChoices } from "@/lib/calendar-zone";
import { zoneOffset, zonePlace } from "@/lib/zone-names";

export function ZoneSelect({ value, device, short, tripZones, onChange, now = Date.now(), every }: { value: string; device: string; short: string; tripZones: readonly string[]; onChange: (zone: string) => void; now?: number; every?: readonly string[] }) {
  const choices = zoneChoices(device, tripZones, every);
  const name = (z: string) => {
    const off = zoneOffset(z, now);
    return off ? `${zonePlace(z)} (${off})` : zonePlace(z);
  };
  const c = t.calendar;
  return (
    <div className="relative inline-flex min-h-8 min-w-0 shrink-0 items-center gap-1 rounded-lg border border-line-strong bg-card px-2 text-meta font-semibold text-ink has-[select:focus-visible]:outline-2 has-[select:focus-visible]:outline-offset-2 has-[select:focus-visible]:outline-accent hover:border-accent" data-cal-zone>
      <Plane size={14} aria-hidden className="shrink-0 text-ink-2" />
      <span aria-hidden className="tabular-nums">
        <span className="font-normal text-ink-2">{c.zoneShown}:</span> {short}
      </span>
      <ChevronDown size={14} aria-hidden className="shrink-0 text-ink-2" />
      <select aria-label={c.zoneLabel} className="absolute inset-x-0 -inset-y-1.5 w-full cursor-pointer appearance-none opacity-0" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value={choices.device}>{c.zoneDevice(name(choices.device))}</option>
        {choices.trip.length > 0 && (
          <optgroup label={c.zoneGroupTrip}>
            {choices.trip.map((z) => (
              <option key={z} value={z}>
                {name(z)}
              </option>
            ))}
          </optgroup>
        )}
        {/* The chosen zone may be one only a flight names and the browser cannot list: keep it selectable. */}
        {value !== device && !choices.trip.includes(value) && !choices.rest.includes(value) && <option value={value}>{name(value)}</option>}
        {choices.rest.length > 0 && (
          <optgroup label={c.zoneGroupAll}>
            {choices.rest.map((z) => (
              <option key={z} value={z}>
                {name(z)}
              </option>
            ))}
          </optgroup>
        )}
      </select>
    </div>
  );
}
