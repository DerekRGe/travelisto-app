import { ChevronRight } from "lucide-react";
import { useMemo } from "react";
import { Link } from "react-router";
import { Disclosure } from "@/components/Disclosure";
import { t } from "@/i18n";
import { noAssistant } from "@/lib/assistant";
import { useContent } from "@/lib/content";
import { stopsWithoutPhoto } from "@/lib/images";
import { useItemIndex } from "@/lib/items";
import { usePeople } from "@/lib/people";
import { useSwitch } from "@/lib/switches";

/**
 * Where no assistant runs, nobody looks for photos but the people on the trip, so its owner sees which stops still have none (issue 43). One
 * closed row: a place with an icon is not a fault, and a trip with an assistant never shows this. Each place opens where "Request a photo"
 * and its "Add your own photo" are.
 */
export function PlacesWithoutPhoto() {
  const people = usePeople();
  const { data } = useContent();
  const index = useItemIndex();
  const clear = useSwitch("clear-pages");
  const shown = clear && !!people.viewer?.admin && noAssistant(people.state?.triage);
  const places = useMemo(() => (shown ? stopsWithoutPhoto(data, index) : []), [shown, data, index]);
  if (!places.length) return null;
  const w = t.planEdit.withoutPhoto;
  return (
    <Disclosure variant="card" className="mt-10" title={w.title} count={places.length}>
      <p className="mb-2 text-sm text-ink-3">{w.how}</p>
      <ul className="divide-y divide-line">
        {places.map((p) => (
          <li key={p.id}>
            <Link to={p.href} className="flex min-h-11 items-center gap-3 py-2 text-base text-ink hover:text-accent">
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{p.name_en}</span>
              <ChevronRight size={16} className="shrink-0 text-ink-3" aria-hidden />
            </Link>
          </li>
        ))}
      </ul>
    </Disclosure>
  );
}
