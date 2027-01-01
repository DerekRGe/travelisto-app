/**
 * The edit screens for the plan (roadmap 3.3), for the trip's owners and travelers:
 *
 *   /plan/edit                 the kinds of plan item, each with how many rows it has
 *   /plan/edit/<kind>          the rows of one kind: search, filter, Add, reorder
 *   /plan/edit/<kind>/<key>    one row's form (`new` to add one); a day's form holds its stops
 *
 * Everything is saved in the DRAFT; everyone keeps reading the published plan until someone publishes (the bar at the top of
 * every screen). Followers never reach it: the router puts the travelers-only page in front, and the API refuses them anyway.
 */
import { useSwitch } from "@/lib/switches";
import clsx from "clsx";
import { ChevronRight } from "lucide-react";
import { Link, useParams } from "react-router";
import { DocEditor, type DocKind } from "@/components/planedit/DocEditor";
import { DraftBar } from "@/components/planedit/DraftBar";
import { ListView } from "@/components/planedit/ListView";
import { FirstStep } from "@/components/planedit/FirstStep";
import { PlacesWithoutPhoto } from "@/components/planedit/PlacesWithoutPhoto";
import { PeopleNamesCard } from "@/components/planedit/PeopleNamesCard";
import { RowEditor } from "@/components/planedit/RowEditor";
import { EmptyState } from "@/components/EmptyState";
import { FeatureScaffold } from "@/components/FeatureScaffold";
import { SectionTitle } from "@/components/PageHeader";
import { t } from "@/i18n";
import { usePeople } from "@/lib/people";
import { useDraft } from "@/lib/plan-draft";
import { collectionOf } from "@/lib/plan-fields";
import { EDITOR, editHref, parseEditPath } from "@/lib/plan-links";
import { listRows } from "@/lib/plan-lists";

const GROUPS: { key: keyof typeof t.planEdit.groups; ids: string[] }[] = [
  { key: "places", ids: ["destinations", "hotels", "restaurants", "shopping", "experiences", "transport", "places"] },
  { key: "days", ids: ["days", "pages", "changesets"] },
  { key: "prepare", ids: ["prep-tasks", "prep-tips", "budget", "images"] },
  { key: "advanced", ids: ["aliases", "retired-facts", "notes"] },
];

function Hub() {
  const { data, reload } = useDraft();
  const people = usePeople();
  const owner = !!people.viewer?.admin;
  const clear = useSwitch("clear-pages");
  const noRows = !!data && GROUPS.every((g) => g.ids.every((id) => { const c = collectionOf(id); return !c || listRows(c.id, data).length === 0; }));
  // A new trip: every kind is empty, so the page says where to begin instead of showing fifteen zeros. A trip made here has published an empty first
  // version. One that never published (version null) is served the plan that came with the app, so its pages show a plan: not a new trip (Q.19).
  const empty = noRows && data?.version !== null;
  const notAdopted = noRows && data?.version === null;
  // A trip made with the setup form that no run has outlined yet (roadmap O.10g).
  const kickoffWaiting = people.state?.triage?.kickoff_waiting === true;
  return (
    <>
      {owner && <PeopleNamesCard onConverted={reload} />}
      {notAdopted && (
        <section className="card mb-2 flex flex-col gap-2 p-4 sm:p-5" aria-labelledby="not-adopted">
          <h2 id="not-adopted" className="font-display text-xl font-medium text-ink">
            {t.planEdit.notAdopted.title}
          </h2>
          <p className="max-w-prose text-sm text-ink-3">{t.planEdit.notAdopted.body}</p>
        </section>
      )}
      {empty && <FirstStep kickoffWaiting={kickoffWaiting} />}
      {GROUPS.filter((g) => g.key !== "advanced" || owner).map((g) => (
        <div key={g.key} className="[&:not(:first-child)]:mt-10">
          <SectionTitle>{t.planEdit.groups[g.key]}</SectionTitle>
          {g.key === "advanced" && <p className="-mt-1 mb-3 text-sm text-ink-3">{t.planEdit.advanced.lede}</p>}
          <ul className={clear ? "card divide-y divide-line overflow-hidden" : "grid grid-cols-[minmax(0,1fr)] gap-2 sm:grid-cols-[repeat(2,minmax(0,1fr))]"}>
            {g.ids.map((id) => {
              const c = collectionOf(id);
              if (!c) return null;
              const n = data ? listRows(c.id, data).length : undefined;
              return (
                <li key={id}>
                  <Link to={editHref(c.id)} className={clsx("flex items-center gap-3 px-4 hover:bg-sunken/60", clear ? "min-h-12 py-2" : "card min-h-16 py-3")}>
                    <span className="min-w-0 flex-1">
                      <span className="block text-base font-medium text-ink">{t.planEdit.collections[id]}</span>
                      {!clear && <span className="line-clamp-2 text-meta text-ink-3">{t.planEdit.blurbs[id]}</span>}
                    </span>
                    {n !== undefined && <span className="shrink-0 rounded-full bg-sunken px-2.5 py-0.5 text-sm tabular-nums whitespace-nowrap text-ink-3">{t.planEdit.countOf(n, t.planEdit.units[id])}</span>}
                    <ChevronRight size={16} className="shrink-0 text-ink-3" aria-hidden />
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
      <PlacesWithoutPhoto />
    </>
  );
}

const DOC_KINDS = new Set(["days", "pages", "changesets", "notes"]);

export default function PlanEditPage() {
  const splat = useParams()["*"];
  const people = usePeople();
  const where = parseEditPath(splat);
  const c = where ? collectionOf(where.coll) : undefined;

  // Another account on this device must not see this one's draft: the account lifecycle resets it (people-session.ts),
  // whether or not this page is open.

  // Changes that waited on this phone settle by what the write queue reports about each one (lib/plan-writes.ts), not here.

  const body = (() => {
    if (splat && !c) return <EmptyState title={t.shell.notFound.title} body={t.shell.notFound.body} action={<Link to={EDITOR} className="btn btn-primary">{t.planEdit.openEditor}</Link>} />;
    if (!where || !c) return <Hub />;
    if (c.ownerOnly && !people.viewer?.admin && where.key !== undefined) return <EmptyState title={t.planEdit.advanced.ownerOnly} action={<Link to={EDITOR} className="btn btn-primary">{t.planEdit.openEditor}</Link>} />;
    if (where.key === undefined) return <ListView c={c} />;
    if (DOC_KINDS.has(c.id)) return <DocEditor kind={c.id as DocKind} docKey={where.key} />;
    return <RowEditor c={c} rowKey={where.key} />;
  })();

  return (
    <FeatureScaffold group="editplan" about={where && c ? t.planEdit.blurbs[c.id] : t.planEdit.hubLede} title={where && c && where.key === undefined ? t.planEdit.collections[c.id] : undefined}>
      {where && c && (
        <div className="-mt-3 mb-2">
          <Link to={EDITOR} className="hit inline-flex min-h-11 items-center text-sm text-ink-3 hover:text-ink">
            {t.planEdit.backToList(t.shell.nav.editplan.label)}
          </Link>
        </div>
      )}
      <DraftBar />
      {body}
    </FeatureScaffold>
  );
}

