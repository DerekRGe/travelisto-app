/**
 * Who sent a forwarded booking email, and whether to believe it (H1).
 *
 *   const who = bookingSender(message.from, parsed.headers, parseUsers(env), emailTrust(env));
 *   if ("reject" in who) message.setReject(who.reject); else store it as who.user
 *
 * The identity that's authorized is the header From, because that is what DMARC authenticates
 * (RFC 7489 §3.1: the DMARC result is about the RFC5322.From domain). It must be:
 *   - unambiguous: exactly one From header holding exactly one mailbox (no group), at most one Sender
 *     header, and a Sender, if present, naming the same mailbox;
 *   - authenticated: the receiving server's own Authentication-Results header reports `dmarc=pass`
 *     with `header.from` equal to the From address's domain;
 *   - a traveler, and the same traveler as the envelope sender (MAIL FROM, Cloudflare's `message.from`).
 *
 * Which Authentication-Results header is trusted: Cloudflare Email Routing prepends its verdict, so it
 * is the topmost one, and its authserv-id is Cloudflare's (`mx.cloudflare.net`, overridable with the
 * EMAIL_AUTHSERV_IDS variable). Anything the sender wrote sits below it. Assumption (Cloudflare doesn't
 * document it): Cloudflare always adds its header and the worker's raw message includes it. If the top
 * header isn't Cloudflare's, or more than one header claims Cloudflare's authserv-id (a sender forging
 * one, so we can't tell which is real), the email is rejected. Everything fails closed.
 *
 * Boundary (RFC 8601 §5): the trusted header must also sit above the first Received line Cloudflare
 * didn't add (its own hops are matched by their `by` server, EMAIL_RECEIVED_BY). Residual risk: a sender
 * running its own MTA can omit its Received lines, so a forged result directly under Cloudflare's hop
 * still looks inside the boundary when Cloudflare adds no plain Authentication-Results of its own. Until
 * live headers are confirmed (EMAIL_AUTH_LIVE_VERIFIED), stored emails are flagged for the trip owner to confirm.
 */
import { addressParser } from "postal-mime";
import type { EMAIL_DECISIONS } from "../src/shared/log-events";

/** How the first line of a stored email starts while its sender check is unconfirmed (EMAIL_AUTH_LIVE_VERIFIED is off): the owner confirms it, not a run. */
export const SENDER_UNCONFIRMED_MARK = "[sender-check: unconfirmed]";

export const DEFAULT_AUTHSERV_IDS = ["mx.cloudflare.net"];

type Header = { key: string; value: string };
export type SenderVerdict = { user: string; address: string } | { reject: string; why: string; code: SenderRejection };
/** The reason code a refusal is logged under (docs/logging.md): `why` is for people and tests, never logged. */
export type SenderRejection = Exclude<(typeof EMAIL_DECISIONS)[number], "stored" | "duplicate" | "preview" | "too_large" | "too_complex">;

const REJECT_UNVERIFIED = "We couldn't verify the sender. Forward it from your usual email account.";
const REJECT_UNKNOWN = "This address only accepts booking confirmations from the trip's travelers.";

/**
 * Received lines whose `by` server ends in one of these are Cloudflare's own hops (override: EMAIL_RECEIVED_BY, comma-separated).
 * Live Email Routing mail (checked 2026-10-18) arrives `by cloudflare-email.net (cloudflare)`.
 */
export const DEFAULT_RECEIVED_BY = ["cloudflare-email.net", "mx.cloudflare.net", "cloudflare.net", "cloudflare.com"];

export interface EmailTrust {
  authservIds: string[];
  receivedBy: string[];
}
const list = (v: string | undefined, fallback: string[]) => {
  const items = (v ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase().replace(/^\./, ""))
    .filter(Boolean);
  return items.length ? items : fallback;
};
/** Which Authentication-Results and Received lines are the receiving server's own (worker vars EMAIL_AUTHSERV_IDS, EMAIL_RECEIVED_BY). */
export function emailTrust(env: { EMAIL_AUTHSERV_IDS?: string; EMAIL_RECEIVED_BY?: string }): EmailTrust {
  return { authservIds: list(env.EMAIL_AUTHSERV_IDS, DEFAULT_AUTHSERV_IDS), receivedBy: list(env.EMAIL_RECEIVED_BY, DEFAULT_RECEIVED_BY) };
}
export const DEFAULT_TRUST: EmailTrust = { authservIds: DEFAULT_AUTHSERV_IDS, receivedBy: DEFAULT_RECEIVED_BY };

/** The `by` server of a Received line (comments ignored), lowercased; null when it names none. */
export function receivedBy(value: string): string | null {
  const m = stripComments(value).match(/(?:^|\s)by\s+([^\s;]+)/i);
  return m ? m[1].toLowerCase().replace(/\.$/, "") : null;
}
const isOwnHop = (value: string, servers: string[]) => {
  const by = receivedBy(value);
  return !!by && servers.some((s) => by === s || by.endsWith(`.${s}`));
};


/** Drop RFC 5322 comments ("(...)", nestable, with backslash escapes) so nothing inside one is read as a result. */
export function stripComments(value: string): string {
  let out = "";
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === "\\") {
      if (depth === 0) out += ch + (value[i + 1] ?? "");
      i++;
      continue;
    }
    if (depth === 0 && ch === '"') quoted = !quoted;
    if (!quoted && ch === "(") {
      depth++;
      continue;
    }
    if (!quoted && ch === ")" && depth > 0) {
      depth--;
      out += " ";
      continue;
    }
    if (depth === 0) out += ch;
  }
  return out;
}

/** Split on `sep` (a ; or whitespace) outside "quoted strings" (backslash escapes honoured). */
function splitOutsideQuotes(value: string, sep: RegExp): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === "\\" && quoted) {
      cur += ch + (value[i + 1] ?? "");
      i++;
      continue;
    }
    if (ch === '"') quoted = !quoted;
    if (!quoted && sep.test(ch)) {
      out.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  out.push(cur);
  return out;
}

/** An Authentication-Results value: its authserv-id and each method's result with its properties. */
export function parseAuthResults(value: string): { authservId: string; results: { method: string; result: string; props: Record<string, string> }[] } {
  const [head, ...parts] = splitOutsideQuotes(stripComments(value), /;/);
  const authservId = (head ?? "").trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  const results = parts
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const [first, ...rest] = splitOutsideQuotes(p, /\s/).filter(Boolean);
      const m = first.match(/^([a-z0-9_.-]+)=([a-z0-9_-]+)$/i);
      const props: Record<string, string> = {};
      for (const kv of rest) {
        const eq = kv.indexOf("=");
        if (eq > 0) props[kv.slice(0, eq).toLowerCase()] = kv.slice(eq + 1).replace(/^"|"$/g, "").toLowerCase();
      }
      return { method: m?.[1].toLowerCase() ?? "", result: m?.[2].toLowerCase() ?? "", props };
    });
  return { authservId, results };
}

// The literal (undecoded) header value, which is what DMARC aligned on. Only `addr-spec` or
// `[phrase] <addr-spec>`: a dot-atom local part (no quoted local parts), no comments, nothing after
// the address. An encoded-word (=?…?=) may appear only in the display name before <…>: decoded, it
// could otherwise smuggle in a different address (postal-mime decodes encoded-words before parsing).
const ATEXT = "[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]";
const ADDR_SPEC = `${ATEXT}+(?:\\.${ATEXT}+)*@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+`;
const QUOTED = '"(?:[^"\\\\\\r\\n]|\\\\.)*"';
const WORD = '[^\\s"<>()@,;:\\\\]+';
const PHRASE = `(?:${QUOTED}|${WORD})(?:\\s+(?:${QUOTED}|${WORD}))*`;
const BARE = new RegExp(`^(${ADDR_SPEC})$`);
const NAMED = new RegExp(`^(?:(${PHRASE})\\s*)?<(${ADDR_SPEC})>$`);

/** The one mailbox in a From/Sender header value, read literally; null when it's empty, a group, several or unclear. */
export function singleMailbox(value: string): string | null {
  const literal = value.trim();
  let address: string | undefined;
  const bare = literal.match(BARE);
  if (bare) address = bare[1];
  else {
    const named = literal.match(NAMED);
    if (!named) return null;
    address = named[2];
  }
  if (address.includes("=?")) return null;
  // Cross-check with a real parser: it must see exactly this one mailbox too.
  const list = addressParser(literal);
  if (list.length !== 1) return null;
  const a = list[0] as { address?: string; group?: unknown[] };
  if (a.group || !a.address || a.address.trim().toLowerCase() !== address.toLowerCase()) return null;
  return address.toLowerCase();
}

const bareDomain = (d: string | undefined) => (d ?? "").toLowerCase().replace(/\.$/, "");

/** The servers named in the trust headers, for the rejection log line: authserv-ids and Received `by` hosts (host names only). */
export function authServersForLog(headers: Header[]): { authserv: string[]; received_by: string[] } {
  const host = (h: string | undefined) => (h ?? "").toLowerCase().replace(/\.$/, "");
  const ok = (h: string) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/.test(h);
  const uniq = (xs: string[]) => [...new Set(xs.filter(ok))].slice(0, 6);
  return {
    authserv: uniq(
      headers
        .filter((h) => h.key === "authentication-results" || h.key === "arc-authentication-results")
        .map((h) => host(parseAuthResults(h.key === "arc-authentication-results" ? h.value.replace(/^\s*i=\d+\s*;/, "") : h.value).authservId)),
    ),
    received_by: uniq(headers.filter((h) => h.key === "received").map((h) => host(receivedBy(h.value) ?? undefined))),
  };
}

/** `users` maps each traveler's address to the account id; the verdict's `user` is that id. */
export function bookingSender(envelopeFrom: string, headers: Header[], users: Record<string, string>, trust: EmailTrust = DEFAULT_TRUST): SenderVerdict {
  const trustedIds = trust.authservIds;
  const envelope = envelopeFrom.trim().toLowerCase();
  const envelopeUser = users[envelope];
  if (!envelopeUser) return { reject: REJECT_UNKNOWN, why: "envelope sender isn't a traveler", code: "not_traveler" };

  const froms = headers.filter((h) => h.key === "from");
  if (froms.length !== 1) return { reject: REJECT_UNVERIFIED, why: `${froms.length} From headers`, code: "from_count" };
  const from = singleMailbox(froms[0].value);
  if (!from) return { reject: REJECT_UNVERIFIED, why: "From isn't exactly one mailbox", code: "from_not_mailbox" };
  const senders = headers.filter((h) => h.key === "sender");
  if (senders.length > 1) return { reject: REJECT_UNVERIFIED, why: "several Sender headers", code: "sender_count" };
  if (senders.length === 1 && singleMailbox(senders[0].value) !== from) return { reject: REJECT_UNVERIFIED, why: "Sender differs from From", code: "sender_mismatch" };

  // RFC 8601 §5: only results added inside our own boundary count. Cloudflare prepends its Received hop(s),
  // and nothing the sender wrote can sit above them, so the boundary ends at the first Received line that
  // isn't Cloudflare's. No Cloudflare hop on top (or no Received at all) means we can't tell: fail closed.
  const received = headers.map((h, i) => ({ h, i })).filter(({ h }) => h.key === "received");
  if (!received.length || !isOwnHop(received[0].h.value, trust.receivedBy)) {
    return { reject: REJECT_UNVERIFIED, why: `no receiving-server Received line on top (saw ${received.map(({ h }) => receivedBy(h.value) ?? "?").join(", ") || "none"})`, code: "no_own_received" };
  }
  const boundary = received.find(({ h }) => !isOwnHop(h.value, trust.receivedBy))?.i ?? headers.length;
  const ar = headers
    .slice(0, boundary)
    .filter((h) => h.key === "authentication-results")
    .map((h) => parseAuthResults(h.value));
  const trusted = new Set(trustedIds.map((s) => s.toLowerCase()));
  const top = ar[0];
  if (!top || !trusted.has(top.authservId)) {
    return { reject: REJECT_UNVERIFIED, why: `no trusted Authentication-Results inside the receiving server's hops (saw ${ar.map((r) => r.authservId).join(", ") || "none"})`, code: "no_trusted_results" };
  }
  const claims = headers.filter((h) => h.key === "authentication-results").map((h) => parseAuthResults(h.value));
  if (claims.filter((r) => trusted.has(r.authservId)).length > 1) return { reject: REJECT_UNVERIFIED, why: "several Authentication-Results claim the receiving server's id", code: "results_claimed_twice" };
  const dmarc = top.results.filter((r) => r.method === "dmarc");
  const domain = from.slice(from.lastIndexOf("@") + 1);
  if (dmarc.length !== 1 || dmarc[0].result !== "pass" || bareDomain(dmarc[0].props["header.from"]) !== bareDomain(domain)) {
    return { reject: REJECT_UNVERIFIED, why: "no DMARC pass aligned with the From domain", code: "no_dmarc_pass" };
  }

  const fromUser = users[from];
  if (!fromUser) return { reject: REJECT_UNKNOWN, why: "From isn't a traveler", code: "from_not_traveler" };
  if (fromUser !== envelopeUser) return { reject: REJECT_UNVERIFIED, why: "envelope and From are different travelers", code: "different_travelers" };
  return { user: fromUser, address: from };
}
