/** Shared by the list card (ItemCard) and the detail sheet (ItemSheet): props, the leading tile, line 2, the Chinese copy button. */
import clsx from "clsx";
import { tripSettings } from "@/shared/trip-settings";
import { BedDouble, Compass, Copy, MapPin, ShoppingBag, Car, Utensils, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import type { ItemSourceType, ItemStatus } from "@/shared/schema";
import { t } from "@/i18n";
import { cityName, useCities, type ItemKind } from "@/lib/items";
import { toast } from "@/lib/toast";
import type { Tone } from "./IconTile";

/** The fields ItemCard understands. Every data row (Hotel, Restaurant, Experience, Shop, TransportLeg…) fits. */
export interface CardItem {
  id: string;
  status: ItemStatus;
  name_en: string;
  name_local?: string;
  city?: string;
  reason?: string;
  decided_on?: string;
  suggested_by?: string;
  source?: string;
  source_type?: ItemSourceType;
  source_url?: string;
  url?: string;
  address_local?: string;
  lat?: number;
  lng?: number;
  needs_booking?: "yes" | "no";
}

export interface Fact {
  label: string;
  value: ReactNode;
  /** span both columns */
  wide?: boolean;
}

/** What both the card face and the detail sheet show about an item. */
export interface ItemViewProps {
  item: CardItem;
  /** Booking rules and the default icon. */
  kind?: ItemKind;
  /** Leading tile: what the item is. Defaults by `kind`. */
  icon?: LucideIcon;
  tone?: Tone;
  /** The type, first on line 2: "Sichuan", "Sight · 3h". */
  subtitle?: ReactNode;
  /** A date for line 2, when the key number is a price. */
  when?: ReactNode;
  /** The one key number, right of the name: a price ("Free", "~A$54 pp") or a date. Never both. */
  metric?: ReactNode;
  /** Hide the city when the list is already filtered/grouped by city. */
  showCity?: boolean;
  /** auto: the status seal in the sheet only; always: also on the card face (when there's no other badge); never: neither. */
  status?: "auto" | "always" | "never";
}

/** Everything the detail sheet adds. */
export interface ItemDetailProps extends ItemViewProps {
  facts?: Fact[];
  /** Body of the sheet: price block, notes, pros/cons… */
  children?: ReactNode;
  /** Extra buttons for the sheet's action row. */
  actions?: ReactNode;
  votes?: boolean;
  comments?: boolean;
  /** "I booked this": auto = when it needs booking and isn't booked yet. */
  booking?: boolean | "auto";
  /** Adds "Show on map" to the sheet (and its Directions). */
  onLocate?: () => void;
  /** A "Details" link (e.g. a city page) in the sheet. */
  href?: string;
  hrefLabel?: string;
}

const KIND_TILE: Partial<Record<ItemKind, { icon: LucideIcon; tone: Tone }>> = {
  destination: { icon: MapPin, tone: "red" },
  hotel: { icon: BedDouble, tone: "gold" },
  restaurant: { icon: Utensils, tone: "clay" },
  experience: { icon: Compass, tone: "teal" },
  shop: { icon: ShoppingBag, tone: "plum" },
  transport: { icon: Car, tone: "blue" },
};
/** The leading tile for an item: the page's icon/tone, else the kind's default. */
export const tileFor = (kind?: ItemKind, icon?: LucideIcon, tone?: Tone): { icon: LucideIcon; tone: Tone } => ({
  icon: icon ?? (kind && KIND_TILE[kind]?.icon) ?? MapPin,
  tone: tone ?? (kind && KIND_TILE[kind]?.tone) ?? "sand",
});

/** ["Sichuan", "Hillmouth", "13 Nov"]: the type, the city (unless hidden) and the date, for line 2 and the sheet header. */
export function useItemLine({ item, subtitle, when, showCity = true }: Pick<ItemViewProps, "item" | "subtitle" | "when" | "showCity">): ReactNode[] {
  const cities = useCities();
  const city = showCity && item.city ? cityName(cities, item.city).en : null;
  return [subtitle, city, when].filter((x) => x !== undefined && x !== null && x !== false && x !== "");
}

/** "a · b · c" from parts that may be elements. */
export function DotList({ parts }: { parts: ReactNode[] }) {
  return (
    <>
      {parts.map((p, i) => (
        <span key={i}>
          {i > 0 && <span aria-hidden> · </span>}
          {p}
        </span>
      ))}
    </>
  );
}

/**
 * Chinese text with a copy button, to show a taxi driver or a waiter (or paste into DiDi / Amap).
 *   <AddressLine address={hotel.address_local} />                 // compact, on a sunken pill
 *   <AddressLine address={hotel.name_local} what="name" large />  // big type for the name-and-address block
 *   <AddressLine address={hotel.name_en} what="name" large local={false} />  // no local-script name: the English one
 */
export function AddressLine({
  address,
  what = "address",
  large = false,
  local = true,
  onCopied,
}: {
  address: string;
  what?: "address" | "name";
  large?: boolean;
  /** Written in the trip's local script (LOCAL_SCRIPT), so tagged with its language; false for an English fallback. */
  local?: boolean;
  /** After a copy (e.g. a usage event). */
  onCopied?: () => void;
}) {
  return (
    <button
      type="button"
      onClick={() => {
        navigator.clipboard?.writeText(address).then(
          () => {
            toast.success(what === "name" ? t.explore.copy.nameCopied : t.explore.copy.addressCopied);
            onCopied?.();
          },
          () => toast.error(t.explore.copy.failed),
        );
      }}
      className={clsx("press group flex min-h-11 w-full items-start gap-3 rounded-lg text-left", large ? "py-1.5" : "bg-sunken px-3 py-2")}
      title={what === "name" ? t.explore.copy.copyName : t.explore.copy.copyAddress}
      aria-label={what === "name" ? t.explore.copy.copyNameAria(address) : t.explore.copy.copyAddressAria(address)}
    >
      <span className="min-w-0 flex-1">
        {/* The name-and-address block stacks the name over the address; say which is which. */}
        {large && <span className="block text-xs font-medium text-ink-3">{what === "name" ? t.explore.copy.name : t.explore.copy.address}</span>}
        <span lang={local ? tripSettings().localScript?.lang : undefined} className={clsx("zh block text-ink [overflow-wrap:anywhere]", large ? (what === "name" ? "text-2xl leading-snug" : "text-lg leading-snug") : "text-sm")}>
          {address}
        </span>
      </span>
      <span className={clsx("inline-flex shrink-0 items-center gap-1 text-xs font-medium text-ink-3 group-hover:text-ink", large ? "self-center" : "mt-0.5")}>
        <Copy size={14} aria-hidden />
        {large && t.explore.copy.copy}
      </span>
    </button>
  );
}
