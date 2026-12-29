/** Topic icons and labels for the Prepare tiles, rows and pages. */
import { Luggage, Plane, ShieldCheck, Smartphone, Ticket, Car, Wallet, Wifi, type LucideIcon } from "lucide-react";
import type { PrepTopic } from "@/shared/schema";
import { t } from "@/i18n";

export const TOPIC_ICON: Record<PrepTopic, LucideIcon> = {
  entry: Plane,
  apps: Smartphone,
  money: Wallet,
  phone: Wifi,
  health: ShieldCheck,
  packing: Luggage,
  around: Car,
  bookings: Ticket,
};

/** Read at render time (language). */
export const topicLabel = (topic: PrepTopic) => t.prepare.topic[topic] ?? topic;
