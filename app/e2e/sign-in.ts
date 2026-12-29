/**
 * Real sign-in for the browser suite: the emailed code and the invitation link, with no dev header. The Worker "sends" mail to
 * its own memory in local development (worker/mail.ts) and the dev-only route /api/dev/mail reads it (worker/dev.ts decides
 * that route exists: never in a deployment).
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";

export interface Mail {
  to: string;
  subject: string;
  text: string;
}

/** The newest mail the Worker "sent" to `email` whose text matches `pattern`; waits a moment for it to arrive. */
export async function waitForMail(request: APIRequestContext, base: string, email: string, pattern: RegExp): Promise<Mail> {
  let found: Mail | undefined;
  await expect
    .poll(
      async () => {
        const res = await request.get(`${base}/api/dev/mail?to=${encodeURIComponent(email)}`);
        const { mail } = (await res.json()) as { mail: Mail[] };
        found = [...mail].reverse().find((m) => pattern.test(m.text));
        return Boolean(found);
      },
      { message: `a mail to ${email} matching ${pattern}`, timeout: 15_000 },
    )
    .toBe(true);
  return found as Mail;
}

/** The invitation link in the mail sent to `email`: its token, and the link itself. */
export async function invitationLink(request: APIRequestContext, base: string, email: string): Promise<{ link: string; token: string }> {
  const mail = await waitForMail(request, base, email, /\/invite\/[\w-]+/);
  const m = mail.text.match(/https?:\/\/\S+\/invite\/([\w-]+)/)!;
  return { link: m[0], token: m[1] };
}

/** The 6-digit code in the newest sign-in mail to `email`. */
export async function emailedCode(request: APIRequestContext, base: string, email: string, after = 0): Promise<string> {
  let code = "";
  await expect
    .poll(
      async () => {
        const res = await request.get(`${base}/api/dev/mail?to=${encodeURIComponent(email)}`);
        const { mail } = (await res.json()) as { mail: Mail[] };
        const m = [...mail].slice(after).reverse().find((x) => /\b\d{6}\b/.test(x.subject) || /code/i.test(x.subject));
        code = m?.text.match(/\b(\d{6})\b/)?.[1] ?? "";
        return code;
      },
      { message: `a sign-in code mailed to ${email}`, timeout: 15_000 },
    )
    .toMatch(/^\d{6}$/);
  return code;
}

/** How many mails to `email` there are now (so a code requested next is the one after these). */
export async function mailCount(request: APIRequestContext, base: string, email: string): Promise<number> {
  const res = await request.get(`${base}/api/dev/mail?to=${encodeURIComponent(email)}`);
  return ((await res.json()) as { mail: Mail[] }).mail.length;
}

/**
 * Sign in as `email` with a code, then accept the invitation link: the whole path an invited person takes, through the Worker's
 * own routes (the page script's calls), leaving the session cookie in this browser context. For a spec that is not ABOUT sign-in
 * but needs a real invited account; the journey that is about it drives the page (e2e/invitations.spec.ts).
 */
export async function joinByInvitation(page: Page, base: string, email: string): Promise<void> {
  const { token } = await invitationLink(page.request, base, email);
  const before = await mailCount(page.request, base, email);
  // A browser always names its origin on a POST; the API client does not, so say it (the Worker refuses a cross-site one).
  const headers = { origin: new URL(base).origin };
  const sent = await page.request.post(`${base}/api/auth/email-otp/send-verification-otp`, { data: { email, type: "sign-in" }, headers });
  expect(sent.status()).toBe(200);
  const code = await emailedCode(page.request, base, email, before);
  const verified = await page.request.post(`${base}/api/auth/sign-in/email-otp`, { data: { email, otp: code }, headers });
  expect(verified.status(), await verified.text()).toBe(200);
  const accepted = await page.request.post(`${base}/api/invitations/${token}/accept`, { data: {}, headers });
  expect(accepted.status(), await accepted.text()).toBe(200);
}
