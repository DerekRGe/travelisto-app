/**
 * Mail the Worker sends on its own account: the sign-in code and the invitation. Through Resend's HTTP API (`fetch`),
 * so the Worker needs no mail binding. Trip-neutral: the words come from the interface catalogues (src/i18n/*\/auth.ts) through one layout (worker/email-layout.ts).
 *
 * No key, local development (worker/dev.ts): the message is kept in this isolate's memory instead of being sent, and
 * `GET /api/dev/mail` (dev only) and the harness (`h.mail`) read it. No key and not development: nothing is sent and
 * the caller is told so, which the person sees as "couldn't send, try again" (roadmap 2.7), never as success.
 *
 * Nothing here logs an address, a code or a link: only that a send happened or failed, and its status.
 */
import { devAllowed } from "./dev";
import type { Env } from "./env";
import { log } from "./log";

export interface Mail {
  to: string;
  subject: string;
  /** The HTML body (worker/email-layout.ts). Every email goes out with both bodies. */
  html: string;
  text: string;
}
export interface CapturedMail extends Mail {
  at: string;
}

/** Thrown when a message was not sent. `retryable` is for the caller's message only: the person is always told to try again. */
export class MailError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "MailError";
  }
}

const MAX_CAPTURED = 100;
const captured: CapturedMail[] = [];
/** What local development and the tests "sent", oldest first. */
export const capturedMail = (): readonly CapturedMail[] => captured;
export const clearCapturedMail = () => {
  captured.length = 0;
};

/** True when a real sender is configured, so a send takes network time (the sign-in code uses this to even out its timing). */
export const mailIsReal = (env: Pick<Env, "RESEND_API_KEY">): boolean => Boolean(env.RESEND_API_KEY?.trim());

export async function sendMail(env: Pick<Env, "RESEND_API_KEY" | "SIGN_IN_FROM" | "DEV_USER_EMAIL" | "COOKIE_DOMAIN">, url: URL, mail: Mail): Promise<void> {
  const key = env.RESEND_API_KEY?.trim();
  if (!key) {
    if (!devAllowed(env, url)) throw new MailError("no mail sender is configured");
    captured.push({ ...mail, at: new Date().toISOString() });
    if (captured.length > MAX_CAPTURED) captured.shift();
    return;
  }
  const from = env.SIGN_IN_FROM?.trim();
  if (!from) throw new MailError("SIGN_IN_FROM is not set");
  let res: Response;
  try {
    res = await log.outbound(
      "api.resend.com",
      () =>
        fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
          body: JSON.stringify({ from, to: [mail.to], subject: mail.subject, html: mail.html, text: mail.text }),
          signal: AbortSignal.timeout(8_000),
        }),
      { target: "resend" },
    );
  } catch (e) {
    throw new MailError(e instanceof Error ? e.name : "send failed");
  }
  if (!res.ok) throw new MailError("the mail service refused the message", res.status);
}
