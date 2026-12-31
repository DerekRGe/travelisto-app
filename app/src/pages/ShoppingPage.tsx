import { Building2, Clock, ShoppingBag, Signpost, Store, Train, type LucideIcon } from "lucide-react";
import type { Tone } from "@/components/IconTile";
import { FeatureScaffold } from "@/components/FeatureScaffold";
import { QuickAddButton } from "@/components/explore/QuickAdd";
import { TrackedCollection } from "@/components/TrackedCollection";
import { DayLink } from "@/components/explore/chips";
import { useContent } from "@/lib/content";
import { fmtDate } from "@/lib/dates";
import { t } from "@/i18n";

type ShopKind = "store" | "market" | "street" | "mall";
const KIND_TILE: Record<ShopKind, { icon: LucideIcon; tone: Tone }> = {
  store: { icon: ShoppingBag, tone: "plum" },
  market: { icon: Store, tone: "clay" },
  street: { icon: Signpost, tone: "sand" },
  mall: { icon: Building2, tone: "blue" },
};

export default function ShoppingPage() {
  const { data } = useContent();
  return (
    <FeatureScaffold group="shopping" phoneLede="hide" actions={<QuickAddButton collection="shopping" />} about={t.explore.shopping.lede}>
      <TrackedCollection
        items={data?.shopping ?? []}
        kind="shop"
        sort={(a, b) => (a.date ?? "9999").localeCompare(b.date ?? "9999") || a.name_en.localeCompare(b.name_en)}
        icon={(s) => KIND_TILE[s.kind]}
        subtitle={(s) => t.explore.shopKinds[s.kind]}
        metric={(s) => s.date && fmtDate(s.date)}
        facts={(s) => [
          { label: t.explore.shopping.what, value: s.what, wide: true },
          {
            label: t.explore.shopping.hours,
            value: s.hours && (
              <span className="inline-flex items-center gap-1">
                <Clock size={14} className="text-ink-3" aria-hidden />
                {s.hours}
              </span>
            ),
          },
          { label: t.explore.shopping.planned, value: s.date && <DayLink date={s.date} /> },
          {
            label: t.explore.shopping.metro,
            value: s.metro && (
              <span className="inline-flex items-start gap-1">
                <Train size={14} className="mt-0.5 shrink-0 text-ink-3" aria-hidden />
                {s.metro}
              </span>
            ),
            wide: true,
          },
        ]}
        body={(s) => s.notes}
        emptyHint={t.explore.shopping.emptyHint}
      />
    </FeatureScaffold>
  );
}
