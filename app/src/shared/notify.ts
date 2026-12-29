/** Notifications shared by the worker (worker/notify.ts) and the app (src/lib/notify.ts). */
import type { Role } from "./api";

/** What a notification is about. Each person switches each kind on or off. */
export const NOTIFY_KINDS = ["approval", "question", "idea-resolved", "booking-deadline", "journal-post", "prep-overdue", "wrap-up", "family-request", "document", "explore-new"] as const;
export type NotifyKind = (typeof NOTIFY_KINDS)[number];

/**
 * The kinds each role can receive. Family members only ever get journal posts they could already read
 * (posts not marked travelers-only); everything else is about votes, bookings and plans they never see.
 */
export const KINDS_FOR_ROLE: Record<Role, readonly NotifyKind[]> = {
  traveler: NOTIFY_KINDS,
  family: ["journal-post"],
};
export const kindAllowedFor = (role: Role, kind: NotifyKind) => KINDS_FOR_ROLE[role].includes(kind);

export const NOTIFY_CHANNELS = ["auto", "push", "email"] as const;
export type NotifyChannel = (typeof NOTIFY_CHANNELS)[number];

export interface NotifyKindPref {
  enabled: boolean;
  channel: NotifyChannel;
}
export interface NotifyPrefs {
  /** The master switch. Off (the default) = nothing is ever sent to this person. */
  enabled: boolean;
  /** Per kind; a kind with no saved choice is on once the master switch is on. */
  kinds: Partial<Record<NotifyKind, NotifyKindPref>>;
}

export interface PushSubscriptionInfo {
  /** The push service address (only the person's own subscriptions are ever listed). */
  endpoint: string;
  label: string | null;
  created_at: string;
  last_ok_at: string | null;
}

/** GET /api/notify */
export interface NotifyState {
  /** False when the server has no push keys: the app hides the whole section. */
  configured: boolean;
  /** VAPID public key (base64url) for PushManager.subscribe, or null when not configured. */
  public_key: string | null;
  /** An email can be sent when this person's push isn't working. */
  email_fallback: boolean;
  kinds: NotifyKind[];
  prefs: NotifyPrefs;
  subscriptions: PushSubscriptionInfo[];
  /** How many times this person said "Not now" to the offer to turn notifications on, on any device. */
  prompt_dismissals: number;
  /**
   * Only for a platform admin (the operator, not a trip owner), and only when push is not configured: which server
   * setting is the problem, as `NAME:missing` or `NAME:malformed` (worker/notify.ts vapidProblems). Settings shows it instead of hiding.
   */
  setup_problems?: string[];
  /** With `setup_problems`: the command that sets each one again. */
  setup_command?: string;
}
/** The offer comes back once after the first "Not now" (when a proposal waits on them), never after the second. */
export const MAX_PROMPT_DISMISSALS = 2;

/** What the service worker receives in a push message. Text is already in the person's language. */
export interface PushPayload {
  title: string;
  body: string;
  /** Same-origin path to open, e.g. "/journal". */
  url: string;
  kind: NotifyKind | "test";
  /** Collapses repeats of the same event on the device. */
  tag?: string;
}
