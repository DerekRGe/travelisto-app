/** "What does it look like?" buttons for a sheet's action row: Baidu Images, the MICHELIN Guide page. */
import { Images, Star } from "lucide-react";
import { t } from "@/i18n";
import { cityName, useCities } from "@/lib/items";

/**
 * Baidu Images for a place, because Google is blocked in a country that blocks it: the
 * Chinese name, which pins down the right place, or else the English name
 * (without "(Chaoyang)"-style branch notes) and the city.
 */
export function photosUrl(item: { name_en: string; name_local?: string }, city?: string) {
  const name = item.name_en.replace(/\s*\([^)]*\)/g, "").trim();
  const q = item.name_local || [name, city].filter(Boolean).join(" ");
  return `https://image.baidu.com/search/index?tn=baiduimage&word=${encodeURIComponent(q)}`;
}

/**
 *   <PhotosLink item={experience} />
 */
export function PhotosLink({ item }: { item: { name_en: string; name_local?: string; city?: string } }) {
  const cities = useCities();
  const city = item.city ? cityName(cities, item.city).en : undefined;
  return (
    <a href={photosUrl(item, city)} target="_blank" rel="noreferrer" className="btn btn-secondary btn-sm" title={t.explore.sheet.photosTitle}>
      <Images size={14} aria-hidden /> {t.explore.sheet.photos}
    </a>
  );
}

/**
 *   {r.michelin_url && <MichelinLink href={r.michelin_url} />}
 */
export function MichelinLink({ href }: { href: string }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className="btn btn-secondary btn-sm" title={t.explore.sheet.michelinTitle}>
      <Star size={14} aria-hidden /> {t.explore.sheet.michelin}
    </a>
  );
}
