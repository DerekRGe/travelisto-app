import { Binoculars, Car, Drama, Mountain, Ticket, Users, type LucideIcon } from "lucide-react";
import type { Experience } from "@/shared/schema";
import { t } from "@/i18n";

export type ExpKind = Experience["kind"];

/**
 * Experience sub-kinds: label (plural, for filters), one (singular), Chinese, icon. (KIND_META.experience is
 * the parent kind.) `label` and `one` are getters, so they follow the current language.
 */
const kind = (k: ExpKind, zh: string, icon: LucideIcon) => ({
  get label() {
    return t.explore.expKinds[k].label;
  },
  get one() {
    return t.explore.expKinds[k].one;
  },
  zh,
  icon,
});
export const EXP_KINDS: Record<ExpKind, { label: string; one: string; zh: string; icon: LucideIcon }> = {
  sight: kind("sight", "", Binoculars),
  tour: kind("tour", "", Users),
  driver: kind("driver", "", Car),
  ticket: kind("ticket", "", Ticket),
  show: kind("show", "", Drama),
  activity: kind("activity", "", Mountain),
};
export const EXP_KIND_ORDER: ExpKind[] = ["sight", "tour", "ticket", "show", "activity", "driver"];
