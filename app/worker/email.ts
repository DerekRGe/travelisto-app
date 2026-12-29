/** Forwarded booking emails (Email Routing → this worker). */
import PostalMime from "postal-mime";
import { ATTACHMENT_MAX_BYTES, ATTACHMENT_TYPES } from "../src/shared/api";
import { putAttachmentOnce } from "./attachments";
import { all, metaStmt, now } from "./db";
import { authServersForLog, bookingSender, emailTrust, SENDER_UNCONFIRMED_MARK } from "./email-auth";
import type { LogFields, LogOutcome } from "../src/shared/log-events";
import { log } from "./log";
import { asPersonId, type PersonId, travelerEmailIds } from "./people";
import type { Env } from "./env";
import { hasFiles } from "./files";
import { noteWaitingWork, tripData } from "./trip-context";

// ---------- forwarded booking emails (Email Routing → this worker) ----------
const MAX_BODY_CHARS = 60_000;
/**
 * Largest raw message accepted: a full-size ticket (ATTACHMENT_MAX_BYTES) as base64 with line breaks is about
 * 1.4× its size, plus room for the message itself. Under Cloudflare's own 25 MiB Email Routing cap.
 */
export const MAX_RAW_EMAIL_BYTES = Math.ceil(ATTACHMENT_MAX_BYTES * 1.4) + 3 * 1024 * 1024;
const TOO_LARGE = "This email is too large to process. Forward the confirmation with smaller attachments.";
const TOO_COMPLEX = "This email is too complicated to process. Forward just the original confirmation in a new email.";
// Well above any real forwarded confirmation, and far below the parser's own defaults (2 MB headers, 10,000 parts).
const PARSER_LIMITS = { maxHeadersSize: 512 * 1024, maxPartCount: 200, maxNestingDepth: 32, maxRfc822NestingDepth: 10, maxForwardedAddresses: 500 };
/** First line of a stored email body while EMAIL_AUTH_LIVE_VERIFIED is off (read by the triage-backlog skill). */
export const SENDER_UNCONFIRMED =
  `${SENDER_UNCONFIRMED_MARK} The app's sender check hasn't been confirmed against live email headers yet (EMAIL_AUTH_LIVE_VERIFIED is off). The trip owner must confirm this email is genuine before it's logged as a booking.`;

/** A redelivery later than this isn't coming: the cron publishes what got stored, so triage still wakes. */
const ABANDONED_AFTER_MS = 30 * 60 * 1000;
const incompleteNote = (missing: string[]) => `[ingest-incomplete] These attachments could not be saved: ${missing.join(", ")}. Ask the sender to forward them again.`;

async function sha256(...parts: (string | ArrayBuffer | Uint8Array)[]) {
  const enc = new TextEncoder();
  const pieces = parts.map((p) => (typeof p === "string" ? enc.encode(p) : p instanceof ArrayBuffer ? new Uint8Array(p) : p));
  // Each part keeps its length, so ("ab","c") and ("a","bc") can't collide.
  const joined = new Uint8Array(pieces.reduce((n, p) => n + p.byteLength + 9, 0));
  let at = 0;
  for (const p of pieces) {
    joined.set(enc.encode(p.byteLength.toString(16).padStart(8, "0") + ":"), at);
    joined.set(p, at + 9);
    at += p.byteLength + 9;
  }
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", joined));
  return [...hash].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Publish the finished email to triage: the row, its completion and the wake-up are one transaction. */
const publishEmail = async (env: Env, row: { dedupe_key: string; email_id: string; user: PersonId; subject: string; body: string | null; attachments: string | null; received_at: string }) => {
  const done = await tripData().batch([
    tripData().prepare("INSERT OR IGNORE INTO inbound_emails (id,user_id,subject,body,attachments,received_at,synced_at,result) VALUES (?,?,?,?,?,?,NULL,NULL)").bind(row.email_id, row.user, row.subject, row.body, row.attachments, row.received_at),
    tripData().prepare("UPDATE inbound_email_ingests SET status='complete',completed_at=?,body=NULL WHERE dedupe_key=?").bind(now(), row.dedupe_key),
    metaStmt(tripData(), "triage_dirty_at", now()),
  ]);
  noteWaitingWork(); // the email handler wakes the routine once the trip is quiet (worker/routine-waker.ts)
  return done;
};

/** Emails whose delivery died partway and was never retried: they reach triage with a note of what's missing. */
export async function finishAbandonedEmails(env: Env) {
  const cutoff = new Date(Date.now() - ABANDONED_AFTER_MS).toISOString();
  const rows = await all<{ dedupe_key: string; email_id: string; user: PersonId; subject: string; body: string | null; attachments: string | null; expected_files: string; started_at: string }>(
    tripData(),
    "SELECT dedupe_key,email_id,user_id AS user,subject,body,attachments,expected_files,started_at FROM inbound_email_ingests WHERE status='ingesting' AND started_at<? ORDER BY started_at LIMIT 10",
    cutoff,
  );
  let failed = 0;
  let first: unknown;
  for (const row of rows) {
    try {
      const stored = (await all<{ filename: string }>(tripData(), "SELECT filename FROM attachments WHERE email_id=?", row.email_id)).map((f) => f.filename);
      const missing: string[] = [];
      for (const name of JSON.parse(row.expected_files) as string[]) {
        const i = stored.indexOf(name);
        if (i === -1) missing.push(name);
        else stored.splice(i, 1);
      }
      const body = missing.length ? `${row.body ?? ""}\n\n${incompleteNote(missing)}` : row.body;
      await publishEmail(env, { ...row, body, received_at: row.started_at });
    } catch (e) {
      if (!failed++) first = e;
    }
  }
  // One line for the pass, not one per email (docs/logging.md → What not to log).
  if (failed) log.error("email.abandoned_failed", first, { count: failed });
  return rows.length - failed;
}

export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&rarr;/g, "→")
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n\n")
    .trim();
}

/** The raw message, or null once it runs past the limit: `rawSize` is only the first check, the stream is what gets parsed. */
async function readRawEmail(stream: ReadableStream<Uint8Array>): Promise<Uint8Array | null> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_RAW_EMAIL_BYTES) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    bytes.set(c, at);
    at += c.byteLength;
  }
  return bytes;
}

/** What happened to one forwarded email, for its `email.received` log line (worker/index.ts). Never the address or body. */
export interface EmailDecision {
  outcome: LogOutcome;
  fields: LogFields<"email.received">;
}
const refused = (decision: LogFields<"email.received">["decision"], more: LogFields<"email.received"> = {}): EmailDecision => ({ outcome: "rejected", fields: { decision, ...more } });

export async function receiveBookingEmail(message: ForwardableEmailMessage, env: Env): Promise<EmailDecision> {
  // The sender is matched to a traveler by sign-in address (the roster's accounts); the booking is attributed to that account's id.
  const users = travelerEmailIds();
  if (!users[message.from.trim().toLowerCase()]) {
    message.setReject("This address only accepts booking confirmations from the trip's travelers.");
    return refused("not_traveler");
  }
  if (message.rawSize > MAX_RAW_EMAIL_BYTES) {
    message.setReject(TOO_LARGE);
    return refused("too_large");
  }
  const raw = await readRawEmail(message.raw);
  if (!raw) {
    message.setReject(TOO_LARGE);
    return refused("too_large");
  }
  let email: Awaited<ReturnType<typeof PostalMime.parse>>;
  try {
    email = await PostalMime.parse(raw, PARSER_LIMITS);
  } catch (e) {
    // A structure limit (EMAXPARTCOUNT and friends): bounce it. Anything else stays a real failure.
    if (typeof (e as { code?: unknown }).code === "string" && (e as { code: string }).code.startsWith("EMAX")) {
      message.setReject(TOO_COMPLEX);
      return refused("too_complex");
    }
    throw e;
  }
  // Authorize the DMARC-authenticated header From, and only when the envelope is the same traveler (H1).
  const sender = bookingSender(message.from, email.headers, users, emailTrust(env));
  if ("reject" in sender) {
    // The reason code and the servers named in the trust headers (never an address or the body): the first live
    // failure shows which receiving servers actually sign (EMAIL_AUTHSERV_IDS, EMAIL_RECEIVED_BY).
    message.setReject(sender.reject);
    return refused(sender.code, authServersForLog(email.headers));
  }
  const user = asPersonId(sender.user);
  const text = (email.text?.trim() || htmlToText(email.html ?? "")).slice(0, MAX_BODY_CHARS);
  // Safety valve until the sender checks are confirmed against live Cloudflare headers: triage reads this
  // first line (triage-backlog step 3c) and waits for the trip owner instead of logging the booking as a fact.
  const flagged = env.EMAIL_AUTH_LIVE_VERIFIED?.trim().toLowerCase() === "true" ? text : `${SENDER_UNCONFIRMED}\n\n${text}`;
  const attachments = email.attachments.map((a) => a.filename ?? a.mimeType).filter(Boolean);
  const subject = (email.subject || "(no subject)").slice(0, 300);
  // Keep the tickets: PDFs, images and wallet passes, skipping tiny inline images (logos, signatures).
  const tickets = hasFiles(env)
    ? email.attachments
        .flatMap((a, i) => {
          const type = (a.mimeType || "").toLowerCase();
          const content = typeof a.content === "string" ? new TextEncoder().encode(a.content) : a.content;
          const size = content.byteLength;
          if (!(ATTACHMENT_TYPES as readonly string[]).includes(type) || size > ATTACHMENT_MAX_BYTES) return [];
          if (type.startsWith("image/") && (a.disposition === "inline" || size < 8_000)) return [];
          const body = content instanceof ArrayBuffer ? content : (content.buffer.slice(content.byteOffset, content.byteOffset + size) as ArrayBuffer);
          return [{ body, size, type, filename: a.filename || `attachment-${i + 1}` }];
        })
        .slice(0, 10)
    : [];
  // The same message from the same authenticated sender is the same key, however often it's delivered. Received
  // headers and the like are left out: they change between deliveries. A fresh forward has a new Message-ID.
  const hashes = await Promise.all(email.attachments.map(async (a) => sha256(typeof a.content === "string" ? a.content : a.content)));
  const dedupeKey = await sha256(user, email.messageId ?? "", subject, email.date ?? "", email.text ?? "", email.html ?? "", hashes.join(","));
  const emailId = `em-${dedupeKey.slice(0, 16)}`;
  const receivedAt = now();
  await tripData().prepare(
    "INSERT INTO inbound_email_ingests (dedupe_key,email_id,user_id,subject,body,attachments,expected_files,status,started_at) VALUES (?,?,?,?,?,?,?,'ingesting',?) ON CONFLICT(dedupe_key) DO NOTHING",
  )
    .bind(dedupeKey, emailId, user, subject, flagged, JSON.stringify(attachments), JSON.stringify(tickets.map((a) => a.filename.slice(0, 200))), receivedAt)
    .run();
  const ingest = await tripData().prepare("SELECT status,started_at FROM inbound_email_ingests WHERE dedupe_key=?").bind(dedupeKey).first<{ status: string; started_at: string }>();
  if (ingest?.status === "complete") return { outcome: "skipped", fields: { decision: "duplicate" } };
  const notBefore = new Date(Date.now() + ABANDONED_AFTER_MS).toISOString();
  // Files first, then the email: a failure here throws, so the delivery is retried and carries on from what's stored.
  for (const [i, a] of tickets.entries()) {
    const id = `at-${(await sha256(dedupeKey, String(i))).slice(0, 16)}`;
    await putAttachmentOnce(env, { id, body: a.body, size: a.size, filename: a.filename, contentType: a.type, user, emailId, notBefore });
  }
  await publishEmail(env, { dedupe_key: dedupeKey, email_id: emailId, user, subject, body: flagged, attachments: JSON.stringify(attachments), received_at: ingest?.started_at ?? receivedAt });
  return { outcome: "ok", fields: { decision: "stored", files: tickets.length, attachments: attachments.length, flagged: flagged !== text } };
}
