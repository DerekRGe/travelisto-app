/**
 * The group's rules, set by the trip administrator (the trip owner) in Settings → Group rules and stored in D1 (`meta` key
 * `group_rules`, worker/group-rules.ts). the trip settings hold the defaults that apply until he changes them.
 *
 *  - `proposal_rule`: how a proposal passes at its close (src/shared/proposals.ts): "majority", "no-objection" or
 *    "everyone". A recorded outcome stays final; a change applies to proposals not yet closed. Proposals published
 *    before POST_TRIP_RULE_FROM keep the old rule whatever this says.
 *  - `stop_edits`: who can change a day's stops straight away (src/shared/stop-edits.ts): "near" (today and
 *    tomorrow; the whole rest of the trip while it is under way) or "any" (any trip day from today on).
 *  - `after_trip`: whether past days are locked, during the trip and after it (switch `past-days-open`, decided 2026-12-31):
 *    "locked" leaves them to the trip owners, "admin" (the stored word from before, kept so that an older Worker still reads
 *    it) leaves them open to every traveler. With the switch off it is the older rule, for once the last trip day has passed:
 *    closed to everyone ("locked"), or the trip administrator alone can still change them ("admin").
 *
 * The worker serves them in /api/me (everyone) and /api/state (travelers), so the app has them offline too.
 *
 *   const rules = parseGroupRules(JSON.parse(row.value));   // never throws: unknown values fall back to the defaults
 */
import { tripSettings } from "./trip-settings";

export const PROPOSAL_RULES = ["majority", "no-objection", "everyone"] as const;
export type ProposalPassRule = (typeof PROPOSAL_RULES)[number];
export const STOP_EDIT_SCOPES = ["near", "any"] as const;
export type StopEditScope = (typeof STOP_EDIT_SCOPES)[number];
export const AFTER_TRIP_RULES = ["locked", "admin"] as const;
export type AfterTripRule = (typeof AFTER_TRIP_RULES)[number];

export interface GroupRules {
  proposal_rule: ProposalPassRule;
  stop_edits: StopEditScope;
  after_trip: AfterTripRule;
  /** Who last changed them (their name, resolved when it is read; the stored value is the account id), and when (absent while the defaults apply). */
  updated_by?: string;
  updated_by_id?: string;
  updated_at?: string;
}

/** The `meta` row they live in. */
export const GROUP_RULES_KEY = "group_rules";

/** The trip's own defaults (its settings), which apply until the group changes them. */
export const defaultGroupRules = (): GroupRules => ({ proposal_rule: tripSettings().groupRules.proposalPassRule, stop_edits: tripSettings().groupRules.stopEditScope, after_trip: tripSettings().groupRules.afterTripEdits });

const isRule = (v: unknown): v is ProposalPassRule => (PROPOSAL_RULES as readonly unknown[]).includes(v);
const isAfter = (v: unknown): v is AfterTripRule => (AFTER_TRIP_RULES as readonly unknown[]).includes(v);
const isScope = (v: unknown): v is StopEditScope => (STOP_EDIT_SCOPES as readonly unknown[]).includes(v);

/** The stored value (or anything else) as rules: each missing or unknown setting is its default. */
export function parseGroupRules(raw: unknown): GroupRules {
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    proposal_rule: isRule(r.proposal_rule) ? r.proposal_rule : defaultGroupRules().proposal_rule,
    stop_edits: isScope(r.stop_edits) ? r.stop_edits : defaultGroupRules().stop_edits,
    after_trip: isAfter(r.after_trip) ? r.after_trip : defaultGroupRules().after_trip,
    ...(typeof r.updated_by === "string" ? { updated_by: r.updated_by } : {}),
    ...(typeof r.updated_by_id === "string" ? { updated_by_id: r.updated_by_id } : {}),
    ...(typeof r.updated_at === "string" ? { updated_at: r.updated_at } : {}),
  };
}

/** The rules the app goes by: /api/state's copy, else /api/me's (family, or before state has loaded), else the defaults. */
export const groupRulesOf = (...sources: ({ group_rules?: GroupRules } | null | undefined)[]): GroupRules => parseGroupRules(sources.find((s) => s?.group_rules)?.group_rules);

/** Whether this person may still change the trip's days once it is over: the "admin" rule, and they are the administrator. */
export const mayEditAfterTrip = (rules: Pick<GroupRules, "after_trip">, admin: boolean | undefined) => rules.after_trip === "admin" && !!admin;

/** Which past days someone may change: none, every trip day once the trip is over ("after"), or any trip day that has passed ("all"). */
export type PastDays = "none" | "after" | "all";

/** Which past days this person may change. `open`: the switch `past-days-open`; an owner is never locked out. */
export const pastDaysFor = (rules: Pick<GroupRules, "after_trip">, admin: boolean | undefined, open: boolean): PastDays =>
  open ? (admin || rules.after_trip !== "locked" ? "all" : "none") : mayEditAfterTrip(rules, admin) ? "after" : "none";
