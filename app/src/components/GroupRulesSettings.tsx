/**
 * Settings → This trip → Group rules (src/shared/group-rules.ts): one row per rule, its name on the left and the choice in
 * force on the right. The trip administrator (the trip owner, `admin` in /api/me) opens a row to pick from its choices; the
 * worker refuses anyone else (worker/group-rules.ts). Other travelers see the same three rows with nothing to open.
 * Family don't see the panel: they neither answer proposals nor change stops.
 *
 *   Proposals pass            With a majority  ⌄
 *   Changing a day's stops    Any trip day     ⌄
 *   Past days                 Any of you can correct them ⌄   (switch `past-days-open`; before it, "After the trip")
 *   Not applied yet.                      [Cancel] [Apply changes]
 *
 * A pick changes nothing for anyone until "Apply changes" (roadmap D.16, F6): the picks wait as a draft, sent in one
 * write. Cancel drops the draft and sends nothing. A failed write keeps the draft, so it can be sent again. The draft is
 * kept on this device like any unfinished form (lib/drafts.ts), so leaving the page does not lose it: it is there, still
 * not applied, on coming back.
 */
import { ChevronDown } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { ChoiceRow, SettingsAction, SettingsGroup, SettingsRow } from "@/components/ui/SettingsGroup";
import { t } from "@/i18n";
import { useDraft } from "@/lib/drafts";
import { useGroupRules } from "@/lib/group-rules";
import { usePeople } from "@/lib/people";
import { useSwitch } from "@/lib/switches";
import { api } from "@/lib/people-api";
import { track } from "@/lib/track";
import { AFTER_TRIP_RULES, type GroupRules, PROPOSAL_RULES, STOP_EDIT_SCOPES } from "@/shared/group-rules";
import { tripReadOnly } from "@/shared/api";

type Key = "proposal_rule" | "stop_edits" | "after_trip";
type Patch = Partial<Pick<GroupRules, Key>>;
type Choice = { label: string; hint: string };
/** The choices of each rule, in the order they are listed. */
const IDS: Record<Key, readonly string[]> = { proposal_rule: PROPOSAL_RULES, stop_edits: ["any", "near"] satisfies (typeof STOP_EDIT_SCOPES)[number][], after_trip: AFTER_TRIP_RULES };
const KEYS = Object.keys(IDS) as Key[];

/** A kept draft, read back: only rules and choices this app knows. */
const knownPicks = (d: unknown): Patch => Object.fromEntries(KEYS.flatMap((k) => (d && typeof d === "object" && IDS[k].includes((d as Record<string, string>)[k]) ? [[k, (d as Record<string, string>)[k]]] : []))) as Patch;

export function GroupRulesSettings() {
  const people = usePeople();
  const rules = useGroupRules();
  const [picks, setPicks] = useState<Patch>({});
  const [state, setState] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  const sending = useRef(false);
  const [open, setOpen] = useState<Key | null>(null);
  const uid = useId();
  const g = t.settings.groupRules;
  const pastDays = useSwitch("past-days-open");
  const admin = !!people.viewer?.admin && !tripReadOnly(people.viewer);
  // What would change: a pick that is already the rule in force is no change (someone else applied it, or it was picked back).
  const patch = Object.fromEntries(KEYS.flatMap((k) => (picks[k] !== undefined && picks[k] !== rules[k] ? [[k, picks[k]]] : []))) as Patch;
  const dirty = Object.keys(patch).length > 0;
  const draft = useDraft<Patch>("group-rules", patch, { enabled: admin, dirty });
  const { load } = draft;
  useEffect(() => {
    if (!admin) return;
    const kept = load();
    if (kept) setPicks(knownPicks(kept));
  }, [admin, load]);
  if (!people.isTraveler) return null;
  const offline = !people.online;
  const saving = state === "saving";
  const disabled = saving || offline;

  const pick = (key: Key, id: string) => {
    setPicks((p) => ({ ...p, [key]: id }));
    setState("idle");
  };
  const cancel = () => {
    setPicks({});
    draft.clear();
    setState("idle");
  };
  const apply = async () => {
    // One write at a time: a second press while the first is on its way sends nothing.
    if (sending.current || !dirty) return;
    sending.current = true;
    setState("saving");
    try {
      await api<GroupRules>("PUT", "/api/group-rules", patch);
      track("settings.group_rules", { detail: Object.entries(patch).map(([k, v]) => `${k}:${v}`).join(",") });
      await people.refresh();
      setPicks({});
      draft.clear();
      setState("saved");
    } catch {
      // The picks stay as they are, to send again.
      setState("failed");
    } finally {
      sending.current = false;
    }
  };

  // The three rules, in the order they come up: deciding, changing the days, and once it's over.
  const names: Record<Key, { name: string; options: Record<string, Choice> }> = {
    proposal_rule: { name: g.proposal.name, options: g.proposal.options },
    stop_edits: { name: g.stops.name, options: g.stops.options },
    after_trip: pastDays ? g.pastDays : g.afterTrip,
  };
  const rows = KEYS.map((key) => ({ key, ...names[key], inForce: rules[key] as string, value: (patch[key] ?? rules[key]) as string, ids: key === "after_trip" && pastDays ? ["admin", "locked"] : IDS[key] }));

  if (!admin)
    return (
      <SettingsGroup title={g.title} footer={g.readOnlyFooter}>
        {rows.map((r) => (
          <SettingsRow key={r.key} label={r.name}>
            <span className="text-ink-2" data-testid={`group-rule-${r.key}`}>{r.options[r.inForce].label}</span>
          </SettingsRow>
        ))}
      </SettingsGroup>
    );

  return (
    <SettingsGroup title={g.title} footer={offline ? g.offline : g.adminFooter}>
      {rows.map((r) => {
        const isOpen = open === r.key;
        const listId = `${uid}-${r.key}`;
        const changed = r.value !== r.inForce;
        return (
          <div key={r.key} className="divide-y divide-line">
            <SettingsAction aria-expanded={isOpen} aria-controls={listId} className="flex-wrap" onClick={() => setOpen(isOpen ? null : r.key)}>
              <span>{r.name}</span>
              <span className={changed ? "ml-auto flex min-w-0 items-center gap-1 font-semibold text-ink" : "ml-auto flex min-w-0 items-center gap-1 font-normal text-ink-2"}>
                <span data-testid={`group-rule-${r.key}`}>{r.options[r.value].label}</span>
                <ChevronDown size={16} className={isOpen ? "shrink-0 rotate-180" : "shrink-0"} aria-hidden />
              </span>
            </SettingsAction>
            {isOpen && (
              <div id={listId} role="radiogroup" aria-label={r.name} className="divide-y divide-line">
                {r.ids.map((id) => (
                  <ChoiceRow key={id} sub name={`group-rule-${r.key}`} label={r.options[id].label} hint={r.options[id].hint} checked={r.value === id} disabled={disabled} onChange={() => pick(r.key, id)} />
                ))}
              </div>
            )}
          </div>
        );
      })}
      {/* The step that changes the trip for everyone, and what came of it: there only when there is a pick to apply or a result to say. */}
      {(dirty || state !== "idle") && (
        <div className="flex min-h-14 flex-wrap items-center justify-between gap-x-3 gap-y-2 px-3.5 py-2.5 text-sm" data-testid="group-rules-apply">
          <p role={state === "failed" ? "alert" : "status"} className={state === "failed" ? "problem min-w-0" : state === "saved" ? "min-w-0 font-medium text-positive" : "min-w-0 text-ink-2"}>
            {state === "failed" ? g.saveFailed : saving ? g.applying : state === "saved" ? g.saved : g.pending}
          </p>
          {dirty && (
            <div className="ml-auto flex gap-2">
              <button type="button" className="btn btn-secondary btn-sm" disabled={saving} onClick={cancel}>
                {t.common.cancel}
              </button>
              <button type="button" className="btn btn-primary btn-sm" disabled={disabled} onClick={() => void apply()}>
                {saving ? g.applying : g.apply}
              </button>
            </div>
          )}
        </div>
      )}
    </SettingsGroup>
  );
}
