/**
 * A trip's booking address (roadmap 4.3, U.8): `<base>+<label>-<6>@<booking domain>`, one Email Routing rule for the whole deployment
 * (docs/hosting/self-hosting.md → Booking emails). The base address is the deployment's own value, the secret `BOOKINGS_EMAIL`
 * (`bookings@mail.<domain>`); unset = the feature is off: no address is shown, and mail to the Worker is refused.
 *
 * The token is `<slug>-<6 random>` (roadmap U.8): the slug is the trip's address label (the first label of its hostname,
 * already unique and never a reserved label), cut at a hyphen so the whole local part stays within 64 characters; the 6
 * random characters are made on first use and replaced by a trip owner on request. The whole token is kept with the trip in
 * the trips index (migration 0068, emptied by 0077 so every stored one is made again in this shape) and looked up as one
 * indexed read. A label can be guessed, so the 6 characters are what lets a message reach a trip's inbox (about a billion
 * choices per trip). (Who may put mail there is still decided by worker/email.ts: only that trip's travelers.)
 *
 * Everything that knows the SHAPE of the address is in this file: reading the token out of a recipient (`recipientToken`)
 * and writing an address (`formatBookingAddress`). A second scheme, for a sender that refuses `+` (one rule per trip,
 * `<token>@<domain>`), is a change to those two functions and to `tripForEmail`'s choice of candidates, and nothing else.
 *
 *   POST /api/booking-address/rotate -> { address }   (a trip owner only: the old address stops working at once)
 *   POST /api/emails/:id/done        -> { id, synced_at }   (a trip owner only, where no assistant runs for the trip: done with a forwarded email)
 */
import { tripAssistant } from "./assistant";
import { isAdmin } from "./auth";
import type { App, Env } from "./env";
import { err } from "./http";
import { commitIfChanged, operation } from "./idempotency";
import { log } from "./log";
import { currentTripId, tripData, type TripContext } from "./trip-context";
import { reservedLabels } from "./trip-address";
import { tripByHostname } from "./trips";
import { now } from "./db";

// ---------- the shape of an address (the only place that knows it) ----------

export interface BookingBase {
  local: string;
  domain: string;
}

/** The deployment's base address, or null when the feature is off (unset, or not a plain `local@domain` without a `+`). */
export function bookingBase(env: Pick<Env, "BOOKINGS_EMAIL">): BookingBase | null {
  const v = env.BOOKINGS_EMAIL?.trim().toLowerCase();
  const m = v?.match(/^([a-z0-9][a-z0-9._-]{0,63})@((?:[a-z0-9-]+\.)+[a-z0-9-]{2,})$/);
  return m ? { local: m[1]!, domain: m[2]! } : null;
}

/** The random part of a token: 6 characters. */
export const RANDOM_LENGTH = 6;
/** A token as the Worker makes them, and as many as it will read back: a label (lower-case letters, digits, hyphens), a hyphen, 6 letters or digits. */
const TOKEN_SHAPE = /^([a-z0-9](?:[a-z0-9-]*[a-z0-9])?)-([a-z0-9]{6})$/;
const ALPHABET = "abcdefghijklmnopqrstuvwxyz234567"; // 32 letters: a random byte maps onto it without bias
const randomPart = (): string => [...crypto.getRandomValues(new Uint8Array(RANDOM_LENGTH))].map((b) => ALPHABET[b % 32]).join("");

/** The longest the whole local part of an address may be (RFC 5321). */
const LOCAL_MAX = 64;

/** The trip's address label: the first label of its hostname. */
export const labelOfHostname = (hostname: string): string => hostname.trim().toLowerCase().split(".")[0] ?? "";

/**
 * The slug a label gives, cut at a hyphen when `<base>+<slug>-<6>` would pass 64 characters (a label with no hyphen that is
 * too long is cut where it must be).
 */
export function slugFor(label: string, base: BookingBase): string {
  const room = LOCAL_MAX - base.local.length - 1 - 1 - RANDOM_LENGTH;
  let slug = label;
  while (slug.length > room) {
    const cut = slug.lastIndexOf("-");
    slug = cut > 0 ? slug.slice(0, cut) : slug.slice(0, room);
  }
  return slug.replace(/-+$/, "");
}

/** A new token for a label: its slug and 6 random characters. */
export const newBookingToken = (label: string, base: BookingBase): string => `${slugFor(label, base)}-${randomPart()}`;

/** The label a token starts with (everything before the last hyphen), or null when it is not shaped like a token. */
export const slugOfToken = (token: string): string | null => TOKEN_SHAPE.exec(token)?.[1] ?? null;

export const formatBookingAddress = (base: BookingBase, token: string): string => `${base.local}+${token}@${base.domain}`;

/**
 * The token in a recipient, or null when the address is not this deployment's booking address with a token on it.
 * Reads what a mail system might hand over: `Name <a+b@d>`, `<a+b@d>`, `"a+b"@d`, any letter case, a trailing dot on the
 * domain. `base+token+anything` is the token before the second `+` (a sender's own tag after it is ignored).
 */
export function recipientToken(recipient: string, base: BookingBase): string | null {
  let a = recipient.trim();
  const angle = a.match(/<([^<>]*)>\s*$/);
  if (angle) a = angle[1]!.trim();
  const at = a.lastIndexOf("@");
  if (at < 1) return null;
  let local = a.slice(0, at).trim();
  const domain = a.slice(at + 1).trim().toLowerCase().replace(/\.$/, "");
  if (local.length >= 2 && local.startsWith('"') && local.endsWith('"')) local = local.slice(1, -1).replace(/\\(.)/g, "$1");
  if (domain !== base.domain) return null;
  local = local.toLowerCase();
  if (!local.startsWith(`${base.local}+`)) return null;
  const token = local.slice(base.local.length + 1).split("+")[0]!;
  return TOKEN_SHAPE.test(token) ? token : null;
}

/** Split a header value that may list several addresses, without splitting inside a quoted display name. */
const addressList = (v: string) => v.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/);

/**
 * The token a message was addressed with: the envelope recipient (`message.to`, which Cloudflare keeps with its `+detail`),
 * and only when that carries none, the `X-Original-To` / `Delivered-To` headers (a forwarder that rewrote the envelope).
 * A token in the envelope is never second-guessed by a header the sender could have written.
 */
export function messageToken(message: Pick<ForwardableEmailMessage, "to" | "headers">, base: BookingBase): string | null {
  const fromEnvelope = recipientToken(message.to ?? "", base);
  if (fromEnvelope) return fromEnvelope;
  for (const name of ["x-original-to", "delivered-to"]) {
    const v = message.headers?.get(name);
    if (!v) continue;
    for (const one of addressList(v)) {
      const t = recipientToken(one, base);
      if (t) return t;
    }
  }
  return null;
}

// ---------- the token of a trip ----------

const TOKEN_TTL_MS = 30_000;
const UNKNOWN_TTL_MS = 5_000;
const tokens = new Map<string, { at: number; token: string }>();
const unknown = new Map<string, number>();
/** Forget what is remembered (tests; a rotation does it too). */
export const clearBookingAddressCache = () => {
  tokens.clear();
  unknown.clear();
};

/**
 * The trip's token, made on first use (so trip creation needs no step of its own: roadmap 4.1 calls nothing). null when
 * no such trip is in the index. Remembered for a short time in this isolate; a rotation clears it here at once.
 */
export async function bookingToken(env: Pick<Env, "DB">, base: BookingBase, tripId: string, t = Date.now()): Promise<string | null> {
  const hit = tokens.get(tripId);
  if (hit && t - hit.at < TOKEN_TTL_MS) return hit.token;
  const read = () => env.DB.prepare("SELECT booking_token AS token, hostname FROM trips WHERE id=?").bind(tripId).first<{ token: string | null; hostname: string }>();
  let row = await read();
  if (!row) return null;
  if (!row.token) {
    // Two isolates may race: the first write wins, and both read the winner.
    await env.DB.prepare("UPDATE trips SET booking_token=? WHERE id=? AND booking_token IS NULL").bind(newBookingToken(labelOfHostname(row.hostname), base), tripId).run();
    row = await read();
    if (!row?.token) return null;
  }
  tokens.set(tripId, { at: t, token: row.token });
  return row.token;
}

/** The trip's booking address, or null when the feature is off (or the trip is not in the index). */
export async function bookingAddress(env: Pick<Env, "DB" | "BOOKINGS_EMAIL">, tripId: string): Promise<string | null> {
  const base = bookingBase(env);
  if (!base) return null;
  const token = await bookingToken(env, base, tripId);
  return token ? formatBookingAddress(base, token) : null;
}

/**
 * Give the trip a new token: the trip's current label and 6 new random characters; the old address stops working at once.
 * Returns the new token (null when there is no such trip).
 */
export async function rotateBookingToken(env: Pick<Env, "DB">, base: BookingBase, tripId: string): Promise<string | null> {
  const row = await env.DB.prepare("SELECT hostname FROM trips WHERE id=?").bind(tripId).first<{ hostname: string }>();
  if (!row) return null;
  const token = newBookingToken(labelOfHostname(row.hostname), base);
  const done = await env.DB.prepare("UPDATE trips SET booking_token=? WHERE id=?").bind(token, tripId).run();
  clearBookingAddressCache();
  return done.meta.changes ? token : null;
}

// ---------- which trip a message is for ----------

/** Why a message reaches no trip. Registered in src/shared/log-events.ts (EMAIL_DECISIONS); the sender is told none of it. */
export type EmailRefusal = "address_off" | "address_missing" | "address_unknown" | "trip_unavailable";
export type EmailRoute = { trip: TripContext } | { refused: EmailRefusal };

/** The trip a forwarded booking email is for, read from its recipient: one indexed read of the token, then the hostname lookup's cache. */
export async function tripForEmail(env: Env, message: Pick<ForwardableEmailMessage, "to" | "headers">, t = Date.now()): Promise<EmailRoute> {
  const base = bookingBase(env);
  if (!base) return { refused: "address_off" };
  const token = messageToken(message, base);
  if (!token) return { refused: "address_missing" };
  // A reserved label is never a trip's (it is refused when a trip is made); say so without a read.
  if (reservedLabels(env).has(slugOfToken(token)!)) return { refused: "address_unknown" };
  const until = unknown.get(token);
  if (until !== undefined && t < until) return { refused: "address_unknown" };
  const row = await env.DB.prepare("SELECT hostname FROM trips WHERE booking_token=?").bind(token).first<{ hostname: string }>();
  if (!row) {
    unknown.set(token, t + UNKNOWN_TTL_MS);
    return { refused: "address_unknown" };
  }
  const trip = await tripByHostname(env, row.hostname);
  return trip === null || trip === "invalid" ? { refused: "trip_unavailable" } : { trip };
}

// ---------- routes ----------

export function registerBookingAddressRoutes(app: App) {
  // A run that held the lock when the assistant was turned off may still acknowledge the same email: whoever is first keeps it (worker/triage.ts).
  // With no assistant nothing else ever closes a forwarded email (roadmap G.10). As the triage ack does it (worker/triage.ts): the body
  // goes, the subject and files stay. `result` is left empty, so each reader gets the words in their own language, and
  // `finished_by_hand` says who closed it, whatever the trip's assistant setting becomes.
  app.post("/emails/:id/done", operation(), async (c) => {
    if (!isAdmin(c)) return err(c, 403, "Only the trip administrator can finish a forwarded email");
    if (tripAssistant(c.env) !== null) return err(c, 409, "An assistant reads this trip's forwarded emails: one is finished by hand only when an owner turned it off in Settings, or the copy has none (ASSISTANT=none)");
    const id = c.req.param("id");
    const found = await tripData().prepare("SELECT synced_at FROM inbound_emails WHERE id=?").bind(id).first<{ synced_at: string | null }>();
    if (!found) return err(c, 404, "Not found");
    const ts = now();
    const update = tripData().prepare("UPDATE inbound_emails SET synced_at=?, finished_by_hand=1, body=NULL WHERE id=? AND synced_at IS NULL").bind(ts, id);
    const done = await commitIfChanged(c, [update], { status: 200, body: { id, synced_at: ts } });
    if (done.kind === "unchanged") return err(c, 409, "This email is already dealt with");
    return done.response;
  });

  app.post("/booking-address/rotate", async (c) => {
    if (!isAdmin(c)) return err(c, 403, "Only the trip administrator can change the booking address");
    const tripId = currentTripId();
    if (!tripId || !bookingBase(c.env)) return err(c, 404, "Booking emails are not set up");
    const base = bookingBase(c.env);
    if (!base) return err(c, 404, "Booking emails are not set up");
    const token = await rotateBookingToken(c.env, base, tripId);
    if (!token) return err(c, 404, "No such trip");
    // On the record with who did it; never the token itself.
    await tripData().prepare("INSERT INTO change_events (at,user_id,entity,entity_id,action) VALUES (?,?,?,?,?)").bind(now(), c.get("userId"), "booking_address", tripId, "rotate").run();
    log.info("booking_address.rotated", {});
    return c.json({ address: formatBookingAddress(base, token) });
  });
}
