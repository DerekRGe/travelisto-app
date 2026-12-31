/**
 * The group's rules (src/shared/group-rules.ts): how proposals pass, and who can change a day's stops straight away.
 * Stored as JSON in D1 `meta` (key `group_rules`); the trip settings hold the defaults used until the trip owner sets them.
 *
 *   GET /api/group-rules                -> GroupRules                 (travelers; also served in /api/me and /api/state)
 *   PUT /api/group-rules { proposal_rule?, stop_edits?, after_trip? } -> GroupRules  (a trip owner only)
 *
 * Every reader takes the stored value: the cron that records proposal outcomes and its notifications
 * (worker/proposals.ts, worker/notify-triggers.ts) and the stop-edit window (worker/stop-edits.ts). A change is
 * audited in change_events (entity `group_rules`, the rules as they were before) with who made it.
 */
import { emptyOn, type Read, readOne } from "./reads";
import { z } from "zod";
import { AFTER_TRIP_RULES, defaultGroupRules, GROUP_RULES_KEY, type GroupRules, parseGroupRules, PROPOSAL_RULES, STOP_EDIT_SCOPES } from "../src/shared/group-rules";
import { isAdmin } from "./auth";
import { isTickDb } from "./d1-budget";
import { now } from "./db";
import type { App } from "./env";
import { err, parse } from "./http";
import { log } from "./log";
import { nameOf, resolvePerson } from "./people";
import { tripData } from "./trip-context";

/** Read once per cron tick (worker/d1-budget.ts): the proposal cron and its reminders share the read. */
const tickRules = new WeakMap<D1Database, Promise<GroupRules>>();

/** The stored rules, else the defaults. Fails soft (a database fault, or a preview ahead of its data): the defaults. */
export function readGroupRules(db: D1Database): Promise<GroupRules> {
  if (!isTickDb(db)) return loadGroupRules(db);
  let p = tickRules.get(db);
  if (!p) tickRules.set(db, (p = loadGroupRules(db)));
  return p;
}

export const groupRulesRead = (db: D1Database): Read<GroupRules> => ({
  stmts: [db.prepare("SELECT value FROM meta WHERE key=?").bind(GROUP_RULES_KEY)],
  out: ([[row]]) => (row ? withEditor(parseGroupRules(JSON.parse(String(row.value)))) : { ...defaultGroupRules() }),
  failed: (e) => emptyOn("meta", { ...defaultGroupRules() })(e),
});
const loadGroupRules = (db: D1Database): Promise<GroupRules> => readOne(db, groupRulesRead(db));

/**
 * Who last changed the rules, by name: the stored value is the account id (`updated_by_id`). Rules saved before accounts hold the name
 * (`updated_by`): it is matched to a member, and shown as it was when it matches nobody. Where no roster is loaded the stored value stays.
 */
function withEditor(r: GroupRules): GroupRules {
  try {
    const id = r.updated_by_id ?? (r.updated_by ? resolvePerson(r.updated_by) : undefined);
    if (!id) return r;
    return { ...r, updated_by: nameOf(id), updated_by_id: id };
  } catch {
    return r; // no roster in this scope: leave what is stored
  }
}

const body = z
  .object({ proposal_rule: z.enum(PROPOSAL_RULES).optional(), stop_edits: z.enum(STOP_EDIT_SCOPES).optional(), after_trip: z.enum(AFTER_TRIP_RULES).optional() })
  .strict()
  .refine((b) => b.proposal_rule || b.stop_edits || b.after_trip, "nothing to change");

export function registerGroupRuleRoutes(app: App) {
  app.get("/group-rules", async (c) => c.json(await readGroupRules(tripData())));

  app.put("/group-rules", async (c) => {
    if (!isAdmin(c)) return err(c, 403, "Only the trip administrator can change the group rules");
    const [d, bad] = await parse(c, body);
    if (bad) return bad;
    const db = tripData();
    const before = await readGroupRules(db);
    const at = now();
    const next: GroupRules = { proposal_rule: d.proposal_rule ?? before.proposal_rule, stop_edits: d.stop_edits ?? before.stop_edits, after_trip: d.after_trip ?? before.after_trip, updated_by_id: c.get("userId"), updated_at: at };
    if (next.proposal_rule === before.proposal_rule && next.stop_edits === before.stop_edits && next.after_trip === before.after_trip) return c.json(before);
    // The rules as they were go on the record with who changed them, in the same batch as the change.
    await db.batch([
      db.prepare("INSERT INTO change_events (at,user_id,entity,entity_id,action,before) VALUES (?,?,?,?,?,?)").bind(at, c.get("userId"), "group_rules", GROUP_RULES_KEY, "change", JSON.stringify({ ...before, changed_to: { proposal_rule: next.proposal_rule, stop_edits: next.stop_edits, after_trip: next.after_trip } }).slice(0, 2000)),
      db.prepare("INSERT INTO meta (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at").bind(GROUP_RULES_KEY, JSON.stringify(next), at),
    ]);
    return c.json(withEditor(next));
  });
}
