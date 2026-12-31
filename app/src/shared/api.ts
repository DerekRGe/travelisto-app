import type { CurrencyCode } from "./trip-settings";
// API contract between worker/ (Hono on Cloudflare Workers + D1) and the React app.
// All routes live under /api. Auth: a Better Auth session (the emailed-code sign-in, worker/auth-instance.ts); the worker maps the
// account to its membership of the trip the hostname names (worker/auth.ts) and that membership's display name and role.
// Triage routes (/api/triage/*) instead require `Authorization: Bearer <TRIAGE_TOKEN>`.

import type { StopOrder } from "./stop-order";
import type { StopEdit } from "./stop-edits";
import type { StopOutcomeState } from "./stops";
import type { GroupRules } from "./group-rules";
import type { Availability } from "./availability";
import type { PhotoRequest } from "./photo-requests";

export type Traveler = string; // "Alex" | "Blair" | "Casey"

export const BACKLOG_TYPES = ["tiktok", "idea", "restaurant", "hotel", "experience", "shopping", "change", "other", "link"] as const;
export type BacklogType = (typeof BACKLOG_TYPES)[number];
// needs-owner: the automated triage left it for the trip owner (a big change they decide, usually with a PR).
// question: triage needs more detail; any traveler can answer in the item's comments.
// needs-local: the cloud run couldn't download the video; the trip owner runs /process-videos on their computer.
export const BACKLOG_STATUSES = ["new", "triaging", "question", "needs-local", "needs-owner", "in-changeset", "accepted", "declined", "done"] as const;
export type BacklogStatus = (typeof BACKLOG_STATUSES)[number];
/** What `PATCH /api/backlog/:id` takes. */
export interface BacklogPatch {
  status?: BacklogStatus;
  resolution_note?: string;
  question_for?: "group";
  question_at?: string;
  /**
   * The status and note the person saw when closing an idea by hand (roadmap G.10): the change is refused (409) once either has moved
   * on, so a close made offline never writes over a newer decision. A close sent with it can be taken back with `reopen`.
   */
  seen?: { status: BacklogStatus; resolution_note: string };
  /** Take back your own last such close: the Worker restores the status, note and author it recorded. Sent with `seen`, alone. */
  reopen?: true;
}

/**
 * Who can do what. traveler: everything. family: view the plan only (the people layer, tickets and
 * spends are travelers-only). Set by the trip membership (worker/accounts.ts): owner and traveler are "traveler", a follower is "family".
 */
export const ROLES = ["traveler", "family"] as const;
export type Role = (typeof ROLES)[number];
/** Older workers don't send `role`; treat a missing role as traveler. `added_by`: the traveler who added a family member. */
export { LANGS, type Lang } from "./languages";
import type { Lang } from "./languages";

/** Who an id in trip data is (roadmap 2.2): the name to show, and whether they are on the trip now (`former`: they left; their history stays). */
export type PersonInfo = { name: string; role: Role | "former"; left?: true };

export interface Me {
  /** The person's account id: what trip data stores for them. Compare ids, not names, to know "is this me". */
  id?: string;
  name: Traveler;
  email: string;
  role?: Role;
  travelers: Traveler[];
  added_by?: Traveler | null;
  /** A trip owner (the trip administrator). */
  admin?: boolean;
  /** Their saved language; null until they pick one (the app then follows the browser). */
  lang?: Lang | null;
  /** The family welcome was dismissed (remembered per person, not per device). */
  welcome_seen?: boolean;
  /** This is a PR preview: it reads the live data but the worker refuses every change (M9). */
  preview?: boolean;
  /** The trip is archived (roadmap U.5c): its people read it, and the worker refuses every change to it. */
  archived?: boolean;
  /** The group's rules (src/shared/group-rules.ts); missing from older workers, so read them with groupRulesOf. */
  group_rules?: GroupRules;
  /** The portal's address (Travelisto, every trip of this account), from the engine's PORTAL_HOST; missing when none is set. */
  portal_url?: string;
  /** Every feature switch's state on this trip (roadmap O.11, src/shared/switches.ts); missing from older workers. Read with `useSwitch`. */
  switches?: Record<string, boolean>;
}

/**
 * Nothing in this trip can be changed from here: a PR preview (M9) or an archived trip (roadmap U.5c). The one test every write
 * control and sender uses; which of the two it is only changes the words shown.
 */
export const tripReadOnly = (me: Pick<Me, "preview" | "archived"> | null | undefined): boolean => Boolean(me?.preview || me?.archived);

/** The 403 message every refused change gets in a PR preview; the app shows its own translated text for it. */
export const PREVIEW_READ_ONLY_ERROR = "This is a read-only preview. Changes are only accepted on the live app.";

/**
 * Family members added in the app (D1 family_members). A traveler adds someone (pending); a different
 * traveler approves them (active), and only then are they invited (an invitation they accept makes them a follower). Travelers are members with the owner or traveler role.
 */
export const FAMILY_CAP_PER_TRAVELER = 8;
export type FamilyStatus = "pending" | "active";
export interface FamilyMember {
  id: string; email: string; name: string; status: FamilyStatus;
  added_by: Traveler; approved_by?: Traveler | null; approved_at?: string | null;
  /** Account ids: who added and approved them, and the follower's own account once they have joined (null before). */
  added_by_id?: string; approved_by_id?: string | null; user_id?: string | null;
  created_at: string; updated_at: string;
}
export interface FamilyEvent {
  id: string; member_id: string; email: string; name: string;
  action: "added" | "approved" | "declined" | "edited" | "removed"; by_user: Traveler; by_user_id?: string; subject_id?: string | null; detail?: string | null; at: string;
}
/** Whether the worker can email invitations (a mail key is set, or this is local development), as the Family page's notice reads it. */
export interface FamilyAccessStatus { connected: boolean; synced_at?: string | null; error?: string | null }
export interface FamilyState { members: FamilyMember[]; events: FamilyEvent[]; cap: number; access: FamilyAccessStatus }
export interface NewFamilyMember { email: string; name: string; /** The language they first see; only used if they have not picked one. */ lang?: Lang }

export interface BacklogItem {
  id: string; type: BacklogType; title: string; url?: string | null; body?: string | null;
  city?: string | null; date?: string | null; target_id?: string | null;
  created_by: Traveler; created_by_id?: string; created_at: string; status: BacklogStatus;
  changeset_id?: string | null; resolution_note?: string | null; updated_at: string;
  /** Who wrote `resolution_note`: `triage` for the assistant, else an account id. Absent on a note older than the column. */
  resolution_note_by_id?: string | null;
  /** On a `question`: who it is for (src/shared/idea-questions.ts). Absent or null reads as `group`. */
  question_for?: "sharer" | "group" | null;
  /** What the pasted link says it is (worker/link-preview.ts). */
  preview_title?: string | null; preview_description?: string | null; preview_image?: string | null; preview_site?: string | null;
}
export interface Vote { target_id: string; user: Traveler; user_id?: string; value: 2 | 1 | -1; updated_at: string }
export interface Comment { id: string; target_id: string; user: Traveler; user_id?: string; body: string; created_at: string }
/** decision "choose" (a group decision): `choice` is the picked option id. */
export interface Approval { changeset_id: string; user: Traveler; user_id?: string; decision: "approve" | "changes" | "choose"; choice?: string | null; note?: string | null; created_at: string }
/**
 * Exchange rates for one calendar day, as local currency per 1 unit of each of the trip's currencies, by ISO code
 * (`rates.XAB = 4.65`: 1 XAB is 4.65 in the trip's own currency). A currency the rate source does not serve is absent.
 * `rate_date` is the ECB business day used: weekends and holidays use the day before.
 * source: "ecb" (European Central Bank reference rate) | "fallback" (ECB unreachable; the last stored rates, or none).
 * A lock saved before roadmap D.3 has its rates as lower-case keys instead of `rates` (src/shared/fx.ts reads both).
 */
export interface FxRates { date: string; rate_date: string; rates: Record<string, number>; source: "ecb" | "fallback" }
/** A currency code the app knows. Which of them this trip offers is `enterableCurrencies()` (src/shared/trip-settings.ts). */
export type FxCurrency = CurrencyCode;
/**
 * The rate locked onto a money record when it's saved: that day's rates, plus `card` when the person
 * entered what their card actually charged (then that currency's rate is the card's effective rate).
 */
export interface FxLock extends FxRates { card?: FxCurrency | null }
/** What the card or bank actually charged in another currency, e.g. A$108.20 for a €500 dinner. */
export interface Charged { charged_amount?: number | null; charged_currency?: FxCurrency | null }

export interface BookingReport extends Charged {
  id: string; target_id: string; user: Traveler; /** The reporter's account id: compare this, not the name, to know whose it is. */ user_id?: string; provider?: string | null; confirmation_ref?: string | null;
  /** Cash paid to date. Legacy rows without is_deposit are fully paid. */
  cost?: number | null; currency?: string | null; notes?: string | null; created_at: string; synced_at?: string | null;
  /**
   * Explicit partial payment; total_cost is the full price in currency when known. With cost 0 it is "pay later":
   * nothing paid yet, total_cost expected (src/shared/to-pay.ts), and paid_by is who is expected to pay.
   */
  is_deposit?: boolean; total_cost?: number | null;
  /** When what's still to pay falls due, when it isn't the item's own day (null = the item's day: a hotel's check-in). */
  due_on?: string | null;
  /** When it was paid (deposit or full). Rates lock to this day. Older reports omit it. */
  paid_on?: string | null;
  /** `cost` in local currency at the locked rate. */
  cost_local?: number | null;
  fx?: FxLock | null;
  /** Last day to cancel for free (ISO date; the cutoff's local date when the time is known), and the terms in words. */
  cancel_by?: string | null;
  /** The exact cutoff (UTC instant) and the IANA zone it was given in, when known. Neither = date-only deadline. */
  cancel_at?: string | null;
  cancel_tz?: string | null;
  cancel_policy?: string | null;
  /** Who this booking covers by name, e.g. "Casey" or "Blair, Casey" ("all" = everyone the item is for). Empty = everyone the item is for. */
  travelers?: string | null;
  /** The same as account ids (the literal "all" stays as it is). Send this, or `travelers` with names or ids. */
  traveler_ids?: string[] | null;
  /** active (counts), cancelled or superseded (history only). Rows from before migration 0014 omit it = active. */
  status?: BookingStatus | null;
  /** The booking this one replaced */
  supersedes?: string | null;
  /** Why it was cancelled or replaced */
  status_note?: string | null;
  updated_at?: string | null;
  updated_by?: string | null;
  updated_by_id?: string | null;
  /** +1 on every edit, cancel or replace; send it back as `expected_version` when editing */
  version?: number | null;
  /** The app's idempotency key for the create */
  client_key?: string | null;
  /** Links reports of one real payment, or keeps two that look alike apart (src/shared/payments.ts). */
  payment_id?: string | null;
  /** Who paid, when it wasn't `user` (e.g. booked on someone else's card). Null = the reporter paid. */
  paid_by?: Traveler | null;
  paid_by_id?: string | null;
}
/** Money back on a cancelled or replaced booking. `amount_local` is at the booking's locked rate. `fee` is a record only. */
export interface BookingRefund {
  id: string; booking_id: string; status: RefundStatus; amount: number; currency: string; amount_local: number;
  fee?: number | null; refunded_on?: string | null; note?: string | null; client_key?: string | null;
  user: Traveler; user_id?: string; created_at: string; updated_at?: string | null; updated_by?: string | null; updated_by_id?: string | null;
}
/** The refund limit's refusal, word for word: the form shows it beside the amount. */
export const REFUND_OVER_LIMIT_ERROR = "Refunds can't be more than what was paid";
export const REFUND_STATUSES = ["pending", "received"] as const;
export type RefundStatus = (typeof REFUND_STATUSES)[number];
export interface NewBookingRefund { status: RefundStatus; amount: number; currency: string; fee?: number; refunded_on?: string; note?: string; client_key?: string }
export const BOOKING_STATUSES = ["active", "cancelled", "superseded"] as const;
export type BookingStatus = (typeof BOOKING_STATUSES)[number];
/** A real price someone saw (not an estimate). `created_at` is set by the server. */
export type QuoteCurrency = CurrencyCode;
export const QUOTE_BASES = ["total", "per_night", "per_person"] as const;
export type QuoteBasis = (typeof QUOTE_BASES)[number];
export interface PriceQuote {
  id: string; target_id: string; user: Traveler; user_id?: string; amount: number; currency: QuoteCurrency; basis: QuoteBasis;
  source?: string | null; url?: string | null; note?: string | null; created_at: string; synced_at?: string | null;
  /** The rates on the day the price was seen. Older quotes omit it. */
  fx?: FxLock | null;
}
export interface ChecklistTick { item_id: string; user: Traveler; user_id?: string; done: boolean; updated_at: string }

/**
 * A prep task marked "Not needed" (skip) or "No deadline" (undated), for the whole group or one person
 * (D1 prep_overrides, migration 0026). `user` is "" on a group row. Reversible, so no vote.
 */
export const PREP_OVERRIDE_SCOPES = ["group", "me"] as const;
export type PrepOverrideScope = (typeof PREP_OVERRIDE_SCOPES)[number];
export const PREP_OVERRIDE_STATES = ["skip", "undated"] as const;
export type PrepOverrideState = (typeof PREP_OVERRIDE_STATES)[number];
/** Who is booking a to-book item (D1 item_owners, migration 0039). Travelers only; family never see it. */
export interface ItemOwner { item_id: string; owner: Traveler; owner_id?: string; set_by: Traveler; set_by_id?: string; set_at: string }
/**
 * Who a to-book item is meant to cover, saved before it is booked (issue #76; table `booking_parties`): account ids of travelers on the
 * trip. No row = the default (everyone the item is for). Who a booking actually covers stays on the booking (`traveler_ids`).
 */
export interface BookingParty { item_id: string; traveler_ids: string[]; set_by_id: string; set_at: string }
export interface PrepOverride { task_id: string; scope: PrepOverrideScope; user: string; user_id?: string; state: PrepOverrideState; set_by: Traveler; set_by_id?: string; set_at: string }
/**
 * A prep task added in the app (the trip's `prep_custom`). `who: "me"` tasks are only sent to whoever added them; a `group` task is everyone's
 * (one tick counts for all) unless `audience_ids` names the travelers it is for (account ids; each of them ticks their own, and the others still see it,
 * marked as not theirs). Left out or null: everyone. The same idea as a document's audience (src/shared/trip-documents.ts) and a plan task's `who`.
 */
export const PREP_CUSTOM_TITLE_MAX = 80;
/** The most travelers a task may name. */
export const PREP_AUDIENCE_MAX = 50;
/** A 409's code: the row was changed or removed after the write read it, so nothing was saved (the app reloads what is there now). */
export const CHANGED_MEANWHILE = "changed_meanwhile";
export interface PrepCustom {
  id: string; topic: string; title: string; due?: string | null; who: "group" | "me"; audience_ids?: string[] | null;
  created_by: Traveler; created_by_id?: string; created_at: string; status: "active" | "removed";
}
export interface NewPrepCustom { topic: string; title: string; due?: string | null; who: "group" | "me"; audience_ids?: string[] | null }
/** `PUT /api/prep/custom/:id/audience`: the travelers a group task is for, or null for everyone. */
export interface PrepAudienceChange { audience_ids: string[] | null }

/** Spend and settle up. A payment (settling a debt) is paid_by → the one person in `split`. */
export type ExpenseCurrency = CurrencyCode;
export const EXPENSE_CATEGORIES = ["food", "transport", "flights", "trains", "lodging", "tickets", "shopping", "other"] as const;
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];
export interface Expense extends Charged {
  id: string; kind: "expense" | "payment"; paid_by: Traveler; paid_by_id?: string; amount: number; currency: ExpenseCurrency;
  description: string; category: ExpenseCategory; date: string; split: Traveler[]; split_ids?: string[]; city?: string | null;
  /** Unequal split: {name: amount in `currency`} adding up to `amount`. Null/missing: equal between `split` (src/shared/shares.ts). Migration 0037. */
  shares?: Record<string, number> | null;
  /** The same shares by account id: what the app compares, so two people with one name stay two. Present on rows from the server. */
  shares_by_id?: Record<string, number> | null;
  created_by: Traveler; created_by_id?: string; created_at: string;
  /** `amount` in local currency at the rate locked for `date` (what settle-up uses). Missing until the server has locked it. */
  amount_local?: number | null;
  fx?: FxLock | null;
  /** +1 on every write; sent back as x-expense-base-version. Older cached rows omit it. */
  version?: number;
  /** The plan item it was for (a data row id such as "sh-disney"), when it was added from a prompt or linked. Migration 0028. */
  item_id?: string | null;
}
/**
 * A traveler hiding Spend's "Did you pay for …?" prompt for one item (D1 spend_prompt_dismissals, migration 0028):
 * someone else paid for them (`covered`) or they aren't doing it (`skip`). Only the viewer's own rows are sent.
 */
export const SPEND_DISMISS_REASONS = ["covered", "skip"] as const;
export type SpendDismissReason = (typeof SPEND_DISMISS_REASONS)[number];
/** An optional stop marked Went (`done`) or Skipped for the whole group (D1 stop_outcomes, migration 0029; src/shared/stops.ts). */
export interface StopOutcome { stop_key: string; outcome: StopOutcomeState; set_by: Traveler; set_by_id?: string; set_at: string }

/** "We're here": a traveler's check-in (D1 checkins, migration 0038). `note` is public to family: up to 140 characters, never coordinates. */
export const CHECKIN_NOTE_MAX = 140;
export interface CheckIn { id: string; at: string; user: Traveler; user_id?: string; date: string; stop_key: string | null; note: string | null; travelers: Traveler[]; traveler_ids?: string[] }
export interface NewCheckIn { id: string; date: string; stop_key?: string | null; note?: string | null; travelers?: Traveler[] }
/**
 * What family may read of presence (GET /api/presence): check-ins and the Went/Skipped marks, nothing else.
 * No names beyond the travelers' first names, no coordinates, no `set_by`.
 */
export interface FamilyCheckIn { id: string; at: string; date: string; stop_key: string | null; note: string | null; travelers: Traveler[] }
export interface FamilyOutcome { stop_key: string; outcome: StopOutcomeState; at: string }
export interface FamilyPresence { checkins: FamilyCheckIn[]; outcomes: FamilyOutcome[] }

/** A ready-to-send invite for a family member, in their language (POST /api/family, POST /api/family/:id/invite). */
export interface FamilyInvite { lang: Lang; subject: string; text: string; link: string; /** The server emailed it (only when email sending is set up and they can already sign in). */ emailed?: boolean }
export type NewFamilyResult = FamilyMember & { invite: FamilyInvite };
export interface SpendDismissal { item_id: string; user: Traveler; user_id?: string; reason: SpendDismissReason; created_at: string }
/** A booking confirmation forwarded by email. `body` is only returned to triage, and cleared once logged. */
export interface InboundEmail {
  id: string; user: Traveler; user_id?: string; subject: string; body?: string | null; attachments: string[];
  received_at: string; synced_at?: string | null; result?: string | null;
  /** The item the email became a booking for (migration 0039): the Emails tab links to it. */
  target_id?: string | null;
  /** 1 when a trip owner marked it dealt with by hand (roadmap G.10, migration 0107); an assistant's acknowledgement stores `result`. */
  finished_by_hand?: number | null;
}
/** A ticket or booking file in the private R2 bucket. Open it at /api/attachments/:id (travelers only). */
export interface Attachment {
  id: string; target_id?: string | null; email_id?: string | null; user: Traveler; user_id?: string;
  filename: string; content_type: string; size: number; created_at: string;
}
/** File types accepted as tickets: PDFs, images and Apple Wallet passes. Max ATTACHMENT_MAX_BYTES each. */
export const ATTACHMENT_TYPES = ["application/pdf", "image/png", "image/jpeg", "image/webp", "image/gif", "image/heic", "application/vnd.apple.pkpass"] as const;
export const ATTACHMENT_MAX_BYTES = 15 * 1024 * 1024;

/** What the automated triage is doing (shown on the Backlog page). */
export interface TriageStatus {
  enabled: boolean; running: boolean; last_started_at?: string | null; last_finished_at?: string | null;
  /** Address to forward booking confirmations to, when email is set up. */
  bookings_email?: string | null;
  /** True when the R2 bucket is connected (tickets can be stored). */
  files_enabled?: boolean;
  /** A trip made with the setup form that has no first outline yet: it waits for the assistant (roadmap O.10g). */
  kickoff_waiting?: boolean;
  /** Which AI runs the assistant (the Worker's `ASSISTANT`). Missing in an older saved answer. */
  assistant?: Assistant;
  /**
   * True when no assistant runs for this trip, because the host runs none (`ASSISTANT=none`, roadmap G.9) or an owner turned it
   * off (G.11): people do its work by hand, and the app says so.
   */
  by_hand?: boolean;
  /** True when the host has an assistant at all, whatever this trip chose (roadmap G.11). Missing from an older Worker. */
  assistant_offered?: boolean;
  /** True when an assistant can claim trips but no change wakes it: it runs on its own schedule only. */
  scheduled?: boolean;
}

/** GET /api/state — the whole people layer in one call (it's tiny: 3 users). */
import type { Assistant } from "./assistants";
import type { ProposalRecord } from "./proposals";

/** A place's photo a traveler uploaded, before a publish puts it in the plan: the item and the photo as the plan would show it. */
export interface PhotoUpload {
  item_id: string;
  photo: import("./schema").ImageInfo;
}

export interface PeopleState {
  me: Me;
  /** Every id the trip's data may name, with the name to show (rename-proof). Missing from older workers. */
  people?: Record<string, PersonInfo>;
  backlog: BacklogItem[];
  votes: Vote[];
  comments: Comment[];
  approvals: Approval[];
  bookings: BookingReport[];
  /** Cancelled and replaced bookings with a cost, and their refunds (travelers only; the payment stays). */
  closed_bookings?: BookingReport[];
  refunds?: BookingRefund[];
  /** Newest first. Older workers (before migration 0002) omit it, so treat as optional. */
  quotes?: PriceQuote[];
  checklist: ChecklistTick[];
  /** Added with migration 0026; optional so an older worker or cached state still renders. */
  prep_overrides?: PrepOverride[];
  /** Who is booking each to-book item (migration 0039); optional so an older worker or cached state still renders. */
  item_owners?: ItemOwner[];
  /** Who each to-book item is meant to cover, where a traveler changed it (issue #76); optional so an older worker or cached state still renders. */
  booking_parties?: BookingParty[];
  /** Explore options added by hand that no publish holds yet, and those still waiting for their details (src/shared/explore-added.ts). Optional, like the above. */
  explore_added?: import("./explore-added").ExploreAdded[];
  /** Place photos travelers uploaded that no publish holds yet (worker/plan/photo-uploads.ts, roadmap O.9). Optional, like the above. */
  photo_uploads?: PhotoUpload[];
  /** Active tasks added in the app: the group's, and my own. */
  prep_custom?: PrepCustom[];
  /** My hidden Spend prompts (migration 0028); optional so an older worker or cached state still renders. */
  spend_dismissals?: SpendDismissal[];
  /** Optional stops marked Went or Skipped (migration 0029); optional so an older worker or cached state still renders. */
  stop_outcomes?: StopOutcome[];
  /** Check-ins of the last few days (migration 0038). */
  checkins?: CheckIn[];
  /** Travelers' unavailable hours (migration 0094, src/shared/availability.ts): this state is travelers only, so no follower ever has them. */
  availability?: Availability[];
  /** Requests for another photo of a place: the open ones and those answered lately (migration 0100, src/shared/photo-requests.ts). Travelers only. */
  photo_requests?: PhotoRequest[];
  /** Proposal first-seen times and recorded outcomes (migration 0034, src/shared/proposals.ts); optional for older workers. */
  proposals?: ProposalRecord[];
  /** Days whose stops were dragged into a new order (migration 0030; src/shared/stop-order.ts). Optional, like the above. */
  stop_orders?: StopOrder[];
  /** Today's and tomorrow's stops changed at once (migration 0033; src/shared/stop-edits.ts). Optional, like the above. */
  stop_edits?: StopEdit[];
  /** The group's rules (src/shared/group-rules.ts), as in /api/me. Optional, like the above. */
  group_rules?: GroupRules;
  /** Added with migration 0003; optional so an older worker or cached state still renders. */
  expenses?: Expense[];
  emails?: InboundEmail[];
  attachments?: Attachment[];
  triage?: TriageStatus;
  /** When the trip's current plan version was published (null before its first publish): an open page holding an older copy reads the plan again. */
  plan_published_at?: string | null;
  /** The newest daily rates, for planning estimates. Missing before migration 0006. */
  fx_latest?: FxRates | null;
}

// ---- mutations (all return the created/updated row; errors: { error: string, code?: string } with 4xx) ----
// Error codes: "not_on_trip" (403: this sign-in isn't on the trip; the app forgets its copy on this device),
// "preview_read_only" (403: previews don't accept changes; the app keeps queued spends and stops sending).
// GET    /api/me                                  -> Me
// PUT    /api/me/prefs        {lang?, welcome_seen?} -> {lang?, welcome_seen?}   (family members too)
// POST   /api/translate       {kind: comment|backlog, id, field?, to} -> {text, cached}   (travelers; Workers AI, cached in D1)
// GET    /api/state                               -> PeopleState
// GET    /api/group-rules                         -> GroupRules   (also in /api/me and /api/state)
// PUT    /api/group-rules     {proposal_rule?, stop_edits?} -> GroupRules   (the trip administrator only; 403 otherwise)
// GET    /api/plan/private                        -> PrivatePlan (src/shared/plan-split.ts; travelers only)
// GET    /api/family                              -> FamilyState
// POST   /api/family         NewFamilyMember      -> FamilyMember (pending; at most FAMILY_CAP_PER_TRAVELER per traveler)
// PATCH  /api/family/:id     { name?, email? } (whoever added them, or the trip owner; a new email needs approval again) -> FamilyMember
// POST   /api/family/:id/approve (a traveler other than the one who added them) -> FamilyMember
// DELETE /api/family/:id     (whoever added them or the trip owner; any traveler may decline a pending one) -> { ok: true }
// GET    /api/fx?date=YYYY-MM-DD                  -> FxRates (that day's rates; fetched from the ECB if not stored yet)
// GET    /api/weather                             -> WeatherForecast (src/shared/weather.ts; family members too)
// POST   /api/backlog        NewBacklog           -> BacklogItem
// PATCH  /api/backlog/:id    { status?, resolution_note? } (creator or the trip owner) -> BacklogItem
// POST   /api/link-preview   { url } -> { ok, title?, description?, image?, site? } (travelers; https public pages only; cached;
//                             image is this app's own /api/link-preview/img/<hash>, the picture kept in R2)
// GET    /api/link-preview/img/:hash   a stored preview picture (travelers)
// DELETE /api/backlog/:id    (creator, only while status = new) -> { ok: true }
// PUT    /api/votes/:targetId { value: 2|1|-1|0 }  (0 = clear) -> { ok: true }
// POST   /api/comments       { target_id, body }  -> Comment
// DELETE /api/comments/:id   (author only)        -> { ok: true }
// PUT    /api/approvals/:changesetId { decision, choice?, note? } -> Approval  (choice required with decision "choose")
// POST   /api/bookings       NewBookingReport     -> BookingReport (201, or 200 with the first one when client_key repeats)
// PATCH  /api/bookings/:id   NewBookingReport & { expected_version? } -> BookingReport (corrected in place; the old version
//                                                   goes to booking_events; 409 if it changed since expected_version)
// POST   /api/bookings/:id/cancel    { note? }    -> BookingReport (status cancelled)
// POST   /api/bookings/:id/paid  BookingPaid -> BookingReport (pay later: the same booking, now paid; a deposit's balance: a new payment, 201)
// POST   /api/bookings/:id/supersede { booking: NewBookingReport, note? } -> the new BookingReport (old one superseded)
// POST   /api/bookings/:id/refunds  NewBookingRefund -> BookingRefund (cancelled/replaced bookings only; 200 when client_key repeats)
// PATCH  /api/bookings/:id/refunds/:refund { status, refunded_on? } -> BookingRefund
// DELETE /api/bookings/:id/refunds/:refund -> { ok: true }
//        (edit/cancel/supersede: whoever reported it, whoever paid (paid_by) or anyone it covers; only active bookings.
//         Changing paid_by on one report changes every report of the same payment.)
// POST   /api/quotes         NewPriceQuote        -> PriceQuote
// DELETE /api/quotes/:id     (author only)        -> { ok: true }
// PUT    /api/checklist      { item_id, done }    -> ChecklistTick
// PUT    /api/bookings/owner { item_id, owner: traveler|null } (travelers; null releases) -> ItemOwner | { ok: true }
// POST   /api/attachments?target_id&filename&new_booking=1[&travelers][&client_key] file body -> Attachment + { booking } (a ticket with no reference yet makes a "Details to come" booking)
// PUT    /api/prep/override  { task_id, scope: group|me, state: skip|undated|null } (null clears) -> PrepOverride | { ok: true }
// POST   /api/prep/custom    NewPrepCustom        -> PrepCustom
// DELETE /api/prep/custom/:id (whoever added it, or the trip owner) -> { ok: true }   (hidden, kept in D1)
// PUT    /api/prep/custom/:id/audience PrepAudienceChange (whoever added it, or the trip owner; a group task) -> PrepCustom
// PUT    /api/expenses/:id   NewExpense (idempotent: the client picks the id) -> Expense
// POST   /api/checkins  NewCheckIn (travelers; the phone picks the id) -> CheckIn;  DELETE /api/checkins/:id (Undo)
// GET    /api/presence  (family too) -> FamilyPresence
// POST   /api/family/:id/invite (whoever added them, or the trip owner; the earlier link stops working) -> FamilyInvite;  POST /api/family -> NewFamilyResult
// PUT    /api/stops/outcome  { stop_key, outcome: done|skipped|null } (any traveler; null clears) -> StopOutcome | { ok: true }
// PUT    /api/stops/order    { date, order: stop keys | null } (any traveler; null = the plan's order) -> StopOrder | { ok: true }
// PUT    /api/spend/prompts  { item_id, reason: covered|skip|null } (mine only; null brings it back) -> SpendDismissal | { ok: true }
// DELETE /api/expenses/:id   (whoever entered it, or the payer) -> { ok: true }
// POST   /api/attachments?target_id=&filename=  raw file body, Content-Type one of ATTACHMENT_TYPES -> Attachment
// GET    /api/attachments/:id  -> the file (inline)
// DELETE /api/attachments/:id  (uploader or the trip owner) -> { ok: true }
//
// Triage (Bearer TRIAGE_TOKEN):
// GET    /api/triage/pending -> { backlog: BacklogItem[] (status new|triaging), bookings: BookingReport[] (active, new or edited, not yet seen),
//                                 cancelled_bookings: BookingReport[] (cancelled/replaced since last seen; ack in bookings_synced),
//                                 emails: InboundEmail[] (synced_at null, with body), questions / local_videos /
//                                 needs_owner: BacklogItem[], approvals: Approval[], comments, new_comments: Comment[] }
// GET    /api/triage/bookings[?all=1] -> { bookings: BookingReport[] } (active ones; all=1 adds cancelled/superseded history)
// POST   /api/triage/bookings { booking: NewBookingReport, user: traveler name } -> BookingReport (idempotent with client_key)
// POST   /api/triage/bookings/:id/cancel    { user, note? } -> BookingReport
// POST   /api/triage/bookings/:id/supersede { user, booking, note? } -> BookingReport
// POST   /api/triage/ack     TriageAck -> { ok: true }
// GET    /api/triage/prep    -> { custom: PrepCustom[] (active, who=group), overrides: PrepOverride[] }
// POST   /api/triage/lock    { run: string } -> { ok: true } | 409 when another run holds the lock (< 60 min old)
// POST   /api/triage/unlock  { run: string } -> { ok: true }

export interface NewBacklog {
  type: BacklogType; title: string; url?: string; body?: string; city?: string; date?: string; target_id?: string;
  preview_title?: string; preview_description?: string; preview_image?: string; preview_site?: string;
  /** True when no one typed the title (it is a placeholder such as "Link from Casey (trip.com)"): the Worker may read the page's own title for it (O.10d). */
  title_derived?: boolean;
}
/**
 * POST /api/bookings/:id/paid: what was still to pay (src/shared/to-pay.ts) was paid. `amount` is what was really
 * paid (it may differ from the expected total); `paid_by` defaults to the expected payer, `paid_on` to today.
 */
export interface BookingPaid extends Charged {
  amount: number; currency: FxCurrency; paid_by?: string; paid_on?: string; expected_version?: number; client_key?: string;
}
export interface NewBookingReport {
  target_id: string; provider?: string; confirmation_ref?: string; cost?: number; currency?: string; notes?: string;
  /**
   * A deposit, with `total_cost` the full price when known. Pay later (paid on arrival, nothing paid yet):
   * `is_deposit: true, cost: 0, total_cost: <expected>, currency`, and `paid_by` = who is expected to pay.
   */
  is_deposit?: boolean; total_cost?: number;
  /** When the balance / pay-later amount falls due, if not the item's own day ("2027-02-05"); null clears it. Omitted on edit keeps it. */
  due_on?: string | null;
  /** On edit, omitted cancel_policy keeps its value; an empty string clears it. */
  paid_on?: string; charged_amount?: number; charged_currency?: FxCurrency; cancel_by?: string; cancel_policy?: string;
  /** Exact cutoff time on cancel_by ("18:00") and its IANA zone ("Europe/Lisbon"); both or neither. The server stores cancel_at. */
  cancel_time?: string; cancel_tz?: string;
  /** Who it covers ("Casey", "Blair, Casey"); leave out when it covers everyone the item is for. */
  travelers?: string;
  /** Idempotency key (8–100 chars of letters, digits, . : _ -): a retried create with the same key returns the first booking. */
  client_key?: string;
  payment_id?: string;
  /** Who paid (a traveler's name), when it wasn't the person reporting it. On edit, omitted keeps it; the reporter's own name clears it. */
  paid_by?: string;
}
export interface NewPriceQuote {
  target_id: string; amount: number; currency: QuoteCurrency; basis: QuoteBasis; source?: string; url?: string; note?: string;
}
export interface TriageAck {
  backlog?: { id: string; status: BacklogStatus; changeset_id?: string; resolution_note?: string; question_for?: "sharer" | "group" }[];
  /** Ack exactly the version reviewed. Legacy id strings can only ack version 0. */
  bookings_synced?: (string | { id: string; version: number })[];
  /**
   * Forwarded emails handled (the body is then deleted). `target_id` files the email's attachments under that item;
   * `booking` (needs `target_id`) records the booking in the app, made by whoever forwarded the email.
   */
  /** `more_bookings`: the same ticket's other items (e.g. the flight home on a return ticket), each recorded as its own booking. */
  emails_synced?: { id: string; result: string; target_id?: string; booking?: Omit<NewBookingReport, "target_id">; more_bookings?: NewBookingReport[] }[];
}
export interface NewExpense {
  kind: Expense["kind"]; paid_by: Traveler; amount: number; currency: ExpenseCurrency; description: string;
  category: ExpenseCategory; date: string; split: Traveler[]; city?: string;
  /** Unequal split (src/shared/shares.ts); leave out or null for equal. Its names are exactly `split`. */
  shares?: Record<string, number> | null;
  charged_amount?: number; charged_currency?: FxCurrency;
  /** The plan item it was for (data row id). Leave out or null for none. */
  item_id?: string | null;
}

// ---------- trip journal ----------
export const JOURNAL_KINDS = ["experience", "food", "hotel", "travel"] as const;
export type JournalKind = (typeof JOURNAL_KINDS)[number];
export const JOURNAL_PHOTO_TYPES = ["image/jpeg", "image/webp", "image/png"] as const;
export const JOURNAL_PHOTO_MAX_BYTES = 6 * 1024 * 1024;
/** One person's photos on one post (the author's own, or what another traveler adds to a shared entry). */
export const JOURNAL_PHOTOS_PER_POST = 10;
/** All photos on one post, from everyone who added to it. */
export const JOURNAL_PHOTOS_PER_SHARED_POST = 30;
/** A photo's optional description; also its alt text. URI-encoded in this header on upload. */
export const JOURNAL_CAPTION_HEADER = "x-journal-caption";
export const JOURNAL_CAPTION_MAX = 300;
/** 409: the id the phone chose already belongs to something else. */
export const JOURNAL_PHOTO_ID_USED = "journal_photo_id_used";
export const JOURNAL_POST_ID_USED = "journal_post_id_used";
export const JOURNAL_ITEM_KINDS = ["hotel", "restaurant", "shop", "experience", "transport", "place"] as const;
export type JournalItemKind = (typeof JOURNAL_ITEM_KINDS)[number];
/** How many plan items one post can link. */
export const JOURNAL_ITEMS_PER_POST = 8;
/** The items a post or draft links; also reads posts and drafts saved before `items` existed (one `item`). */
export const journalItemsOf = (p: { items?: JournalItem[] | null; item?: JournalItem | null }): JournalItem[] => p.items ?? (p.item ? [p.item] : []);
/** The thing in the plan a post is about. */
export interface JournalItem {
  id: string;
  kind: JournalItemKind;
  name: string;
  name_local?: string;
}
export interface JournalPost {
  id: string;
  author: string;
  /** The author's account id: compare this, not the name, to know whose it is. */
  author_id?: string;
  /** The trip date (TRIP_TZ) the post is filed under */
  trip_date: string;
  kind: JournalKind | null;
  /** Everything in the plan the post is about, in the order the author linked them (dinner, then the show). */
  items: JournalItem[];
  /** The first of `items`, or null. Kept for app versions from before a post could link several. */
  item: JournalItem | null;
  body: string;
  travelers_only: boolean;
  created_at: string;
  mine: boolean;
  /** Photo ids, served at /api/journal/photos/<id> */
  photos: string[];
  /** Descriptions, by photo id; photos without one aren't listed */
  captions?: Record<string, string>;
  /** Who added each photo that the author didn't (a shared entry), by photo id. */
  photo_by?: Record<string, string>;
  /** Photos the caller may remove: ones they added, or every photo on their own post. */
  removable?: string[];
  /** The language the words were written in (null: unknown, an old post). */
  lang?: Lang | null;
  /** The words and captions in each other language, once translated (JournalText shows the reader's). */
  translated?: Partial<Record<Lang, { body?: string; captions?: Record<string, string> }>>;
  /** Reactions: each one with who gave it (display names), and whether the caller did. */
  reactions?: JournalReaction[];
  replies?: JournalReply[];
}
/** The small fixed set of reactions; the key is what's stored and sent, the emoji only what's shown. */
export const JOURNAL_REACTIONS = { heart: "❤️", laugh: "😂", wow: "😮", clap: "👏" } as const;
export type JournalReactionKey = keyof typeof JOURNAL_REACTIONS;
export const JOURNAL_REACTION_KEYS = Object.keys(JOURNAL_REACTIONS) as JournalReactionKey[];
export const JOURNAL_REPLY_MAX = 500;
export interface JournalReaction {
  key: JournalReactionKey;
  /** Display names, oldest first */
  by: string[];
  mine: boolean;
}
export interface JournalReply {
  id: string;
  author: string;
  author_id?: string;
  /** Written by a family member (shown so travelers know who's reading). */
  family: boolean;
  body: string;
  lang: Lang | null;
  translated?: Partial<Record<Lang, string>>;
  created_at: string;
  mine: boolean;
  /** The caller may delete it: their own, or any reply for a traveler. */
  removable: boolean;
}
/** Per person, across devices: what they've already seen of the journal. */
export interface JournalSeen {
  /** The newest post (created_at) they had seen when they last looked. */
  feed: string | null;
  /** The newest reaction or reply they had seen. */
  activity: string | null;
}
/** What's new for the caller since they last looked (GET /api/journal/activity). */
export interface JournalActivity {
  new_posts: number;
  reactions: number;
  replies: number;
  seen: JournalSeen;
}
