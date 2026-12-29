/**
 * Map layers: one colour (components/map/categories.ts) + icon per kind of place, shared by the pins
 * (map/icons.ts SVG) and the chips that toggle them (lucide components), so the
 * chips double as the legend.
 */
import { BedDouble, Binoculars, Flag, ShoppingBag, Ticket, TrainFront, Utensils, type LucideIcon } from "lucide-react";
import { t } from "@/i18n";
import { KIND_META, type ItemKind } from "@/lib/items";
import type { PinIcon } from "./icons";

export type LayerId = "hotels" | "food" | "experiences" | "pickups" | "stations" | "sights" | "shopping";

export interface LayerDef {
  id: LayerId;
  /** In the current language (a getter). */
  readonly label: string;
  color: string;
  icon: PinIcon;
  Icon: LucideIcon;
}

/** A layer whose label is looked up when it's read, so it follows the current language. */
const layer = (id: LayerId, color: string, icon: PinIcon, Icon: LucideIcon): LayerDef => ({
  id,
  get label() {
    return t.map.layers[id];
  },
  color,
  icon,
  Icon,
});

export const MAP_LAYERS: LayerDef[] = [
  layer("hotels", KIND_META.hotel.pin, "hotel", BedDouble),
  layer("food", KIND_META.restaurant.pin, "food", Utensils),
  layer("experiences", KIND_META.experience.pin, "ticket", Ticket),
  layer("pickups", "var(--cat-pickup)", "pickup", Flag),
  layer("stations", KIND_META.transport.pin, "station", TrainFront),
  layer("sights", "var(--cat-sight)", "sight", Binoculars),
  layer("shopping", KIND_META.shop.pin, "shop", ShoppingBag),
];

export const LAYER: Record<LayerId, LayerDef> = Object.fromEntries(MAP_LAYERS.map((l) => [l.id, l])) as Record<LayerId, LayerDef>;

/** Default pin icon per item kind (single-kind maps such as the Explore pages). */
export const KIND_ICON: Record<ItemKind, PinIcon> = {
  destination: "city",
  hotel: "hotel",
  restaurant: "food",
  shop: "shop",
  experience: "ticket",
  transport: "station",
  place: "city",
};


/** Pin icon for a places.csv row. */
export const placeIcon = (k: string): PinIcon =>
  k === "airport" ? "airport" : k === "station" ? "station" : k === "pickup" ? "pickup" : k === "sight" ? "sight" : k === "hotel" ? "hotel" : "city";
