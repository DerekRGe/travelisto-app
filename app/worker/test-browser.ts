/**
 * A tiny browser for the Worker tests that sign in for real (no dev header): a cookie jar with the rules that matter here
 * (Domain matching, host-only cookies, Secure over http only when asked) on top of the harness's `call`.
 *
 *   const b = browser(h);
 *   await b.call("POST", "/api/auth/email-otp/send-verification-otp", { email, type: "sign-in" }, { host: "travelisto.example.test" });
 */
import type { Harness } from "./test-harness";

interface Stored {
  name: string;
  value: string;
  /** The Domain attribute, lower case, or undefined for a host-only cookie. */
  domain?: string;
  /** The host that set it (host-only cookies go back to exactly this host). */
  host: string;
  secure: boolean;
}

export interface SetCookie {
  name: string;
  value: string;
  attrs: Record<string, string | true>;
  raw: string;
}

export function parseSetCookie(raw: string): SetCookie {
  const [pair, ...rest] = raw.split(";").map((p) => p.trim());
  const eq = pair.indexOf("=");
  const attrs: Record<string, string | true> = {};
  for (const a of rest) {
    const i = a.indexOf("=");
    attrs[(i === -1 ? a : a.slice(0, i)).toLowerCase()] = i === -1 ? true : a.slice(i + 1);
  }
  return { name: pair.slice(0, eq), value: pair.slice(eq + 1), attrs, raw };
}

export function browser(h: Harness) {
  const jar: Stored[] = [];
  const cookieHeader = (host: string, scheme: string) =>
    jar
      .filter((c) => (c.domain ? host === c.domain || host.endsWith(`.${c.domain}`) : host === c.host) && (!c.secure || scheme === "https"))
      .map((c) => `${c.name}=${c.value}`)
      .join("; ");

  async function call(method: string, path: string, body?: unknown, opts: { host: string; scheme?: "http" | "https"; origin?: string | null; headers?: Record<string, string>; ip?: string } = { host: "" }) {
    const scheme = opts.scheme ?? "https";
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    const cookie = cookieHeader(opts.host, scheme);
    if (cookie) headers.cookie = cookie;
    if (opts.origin !== null && method !== "GET") headers.origin = opts.origin ?? `${scheme}://${opts.host}`;
    if (opts.ip) headers["cf-connecting-ip"] = opts.ip;
    const res = await h.call(method, path, body, { host: opts.host, scheme, headers });
    const setCookies = res.headers.getSetCookie().map(parseSetCookie);
    for (const sc of setCookies) {
      const i = jar.findIndex((c) => c.name === sc.name && c.domain === (typeof sc.attrs.domain === "string" ? sc.attrs.domain.toLowerCase() : undefined) && (c.domain || c.host === opts.host));
      const gone = sc.value === "" || sc.attrs["max-age"] === "0";
      if (i !== -1) jar.splice(i, 1);
      if (!gone) jar.push({ name: sc.name, value: sc.value, domain: typeof sc.attrs.domain === "string" ? sc.attrs.domain.toLowerCase() : undefined, host: opts.host, secure: sc.attrs.secure === true });
    }
    return { ...res, setCookies };
  }
  return { call, jar, tamper: (name: RegExp) => jar.forEach((c) => name.test(c.name) && (c.value = `${c.value.slice(0, -3)}${c.value.endsWith("AAA") ? "BBB" : "AAA"}`)) };
}
export type Browser = ReturnType<typeof browser>;

/** What a stubbed mail service received, and the stub: `vi.spyOn(globalThis, "fetch").mockImplementation(resendStub(sent))`. */
export interface Sent {
  from: string;
  to: string;
  subject: string;
  html: string;
  text: string;
  authorization: string;
}
export const resendStub = (sent: Sent[], respond: () => Response | Promise<Response> = () => Response.json({ id: "stub" })) => {
  const real = globalThis.fetch; // taken before the spy replaces it: anything but the mail service (the local database's own calls) goes through
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname !== "api.resend.com") return real(input, init);
    const body = JSON.parse(String(init?.body)) as { from: string; to: string[]; subject: string; html: string; text: string };
    const res = await respond();
    if (res.ok) sent.push({ from: body.from, to: body.to[0], subject: body.subject, html: body.html, text: body.text, authorization: String((init?.headers as Record<string, string>).authorization) });
    return res;
  };
};

/** The 6-digit code in the newest sign-in mail sent to `email`. */
export function lastCode(sent: readonly { to: string; text: string }[], email: string): string | null {
  const mail = [...sent].reverse().find((m) => m.to === email.toLowerCase() && /\b\d{6}\b/.test(m.text));
  return mail?.text.match(/\b(\d{6})\b/)?.[1] ?? null;
}
