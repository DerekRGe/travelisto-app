import { describe, expect, it } from "vitest";
import { CODE_MINUTES } from "./code-lifetime";
import { CODE_MINUTES as FROM_AUTH } from "./auth-instance";
import { codeEmail, escapeHtml, inviteEmail, notifyEmail, type RenderedEmail } from "./email-layout";
import { PORTAL_THEME } from "../src/shared/theme-presets";
import { auth as en } from "../src/i18n/en/auth";
import { auth as esMX } from "../src/i18n/es-MX/auth";

/** Gmail clips a message above about 102 KB; stay well under it. */
const EMAIL_MAX_BYTES = 100_000;
const LINK = "https://trips.example.test/invite/abc123-token";
const EXPIRES = "2026-12-05T09:30:00.000Z";
const typed = { by: `Sam <b>"O'Neil"</b> & Co`, trip: `<script>alert(1)</script> Trip & "Co"`, role: "Traveler" };
const langs = ["en", "es-MX"] as const;

const all = (lang: "en" | "es-MX") => ({
  code: codeEmail(lang, "482913"),
  invite: inviteEmail(lang, { ...typed, link: LINK, expiresAt: EXPIRES }),
  notify: notifyEmail(lang, { title: "A title", body: "A sentence.", url: "https://trips.example.test/approvals" }),
});
const every = (): [string, RenderedEmail][] => langs.flatMap((l) => Object.entries(all(l)).map(([k, v]): [string, RenderedEmail] => [`${k} ${l}`, v]));
/** What a person reads in the HTML: no style, no title, no tags, entities turned back. */
const visibleText = (html: string) =>
  html
    .replace(/<style>[\s\S]*?<\/style>/g, "")
    .replace(/<title>[\s\S]*?<\/title>/g, "")
    .replace(/<[^>]+>/g, "\n")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");

/** Each piece is found after the one before it. */
function inOrder(where: string, label: string, pieces: string[]) {
  let at = -1;
  for (const s of pieces) {
    const i = where.indexOf(s, at + 1);
    expect(i, `${label}: "${s}" after the previous piece`).toBeGreaterThan(at);
    at = i;
  }
}

describe("the sign-in code email", () => {
  for (const lang of langs) {
    const m = (lang === "en" ? en : esMX).mail;
    it(`${lang}: the code leads the subject and sits alone in a monospace box; the text holds the same code, expiry and words`, () => {
      const e = codeEmail(lang, "482913");
      expect(e.subject).toBe(m.code.subject("482913"));
      expect(e.subject.startsWith("482913")).toBe(true);
      expect(e.html).toMatch(/<td class="sunk ink code"[^>]*font-family:'SF Mono'[^>]*font-size:32px[^>]*letter-spacing:8px[^>]*>482913<\/td>/);
      expect(e.text).toContain("\n\n482913\n\n");
      expect(e.html).toContain(escapeHtml(m.code.note(CODE_MINUTES)));
      expect(e.text).toContain(m.code.note(CODE_MINUTES));
      const order = [m.code.heading, m.code.lead, "482913", m.code.note(CODE_MINUTES), m.footer];
      inOrder(visibleText(e.html), "html", order);
      inOrder(e.text, "text", order);
    });
  }
  it("the expiry is the code's real lifetime: one constant, read by both", () => {
    expect(FROM_AUTH).toBe(CODE_MINUTES);
    expect(codeEmail("en", "111111").text).toContain(`${CODE_MINUTES} minutes`);
  });
});

describe("the invitation email", () => {
  for (const lang of langs) {
    it(`${lang}: the HTML and the text hold the same link, date and sentences, in the same order`, () => {
      const e = inviteEmail(lang, { ...typed, link: LINK, expiresAt: EXPIRES });
      const m = (lang === "en" ? en : esMX).mail;
      const date = new Intl.DateTimeFormat(lang === "en" ? "en-AU" : "es-MX", { dateStyle: "long", timeZone: "UTC" }).format(new Date(EXPIRES));
      expect(date).toMatch(/2026/);
      for (const part of [e.html, e.text]) {
        expect(part).toContain(LINK);
        expect(part).toContain(date);
      }
      const order = [m.invite.heading(typed.trip), m.invite.lead(typed.by, typed.role), LINK, m.invite.note(date), m.footer];
      inOrder(visibleText(e.html), "html", order);
      inOrder(e.text, "text", order);
      expect(e.subject).toBe(m.invite.subject(typed.by, typed.trip));
    });
  }
  it("values typed by people are escaped in the HTML and left alone in the text", () => {
    const e = inviteEmail("en", { ...typed, link: LINK, expiresAt: EXPIRES });
    expect(e.html).not.toContain("<script>");
    expect(e.html).not.toContain("<b>");
    expect(e.html).toContain("&lt;script&gt;alert(1)&lt;/script&gt; Trip &amp; &quot;Co&quot;");
    expect(e.html).toContain("Sam &lt;b&gt;&quot;O&#39;Neil&quot;&lt;/b&gt; &amp; Co");
    expect(e.text).toContain(typed.trip);
    const tricky = inviteEmail("en", { ...typed, link: 'https://x.test/a?b=1&c="2"', expiresAt: EXPIRES });
    expect(tricky.html).toContain('href="https://x.test/a?b=1&amp;c=&quot;2&quot;"');
  });
});

describe("every email", () => {
  it.each(every())("%s: no image, no remote resource, no script, under the size limit, at most 600 px wide", (_n, e) => {
    expect(e.html).not.toMatch(/<img\b/i);
    expect(e.html).not.toMatch(/<link\b/i);
    expect(e.html).not.toMatch(/<script\b/i);
    expect(e.html).not.toMatch(/@import/i);
    expect(e.html).not.toMatch(/url\(/i);
    expect(e.html).not.toMatch(/\bsrc\s*=/i);
    expect(e.html).not.toMatch(/data:/i);
    expect(new TextEncoder().encode(e.html).length).toBeLessThan(EMAIL_MAX_BYTES);
    const widths = [...e.html.matchAll(/style="max-width:(\d+)px/g)].map((m) => Number(m[1]));
    expect(Math.max(...widths)).toBeLessThanOrEqual(600);
    expect(e.html).toMatch(/<style>[^<]*prefers-color-scheme: dark/);
    expect(e.html).toMatch(/display:none;max-height:0/); // the hidden preheader
    expect(e.html.match(/<style>/g)).toHaveLength(1);
  });

  it.each(every())("%s: every colour is one of PORTAL_THEME's", (_n, e) => {
    const { light, dark } = PORTAL_THEME;
    for (const c of [light.paper, light.surface, light.ink, light.muted, light.line, dark.paper, dark.surface, dark.ink]) expect(e.html).toContain(c);
    const theme = new Set([...Object.values(light), ...Object.values(dark)].map((c) => c.toLowerCase()));
    for (const [hex] of e.html.matchAll(/#[0-9a-f]{6}\b/gi)) expect(theme.has(hex.toLowerCase()), hex).toBe(true);
  });

  it.each(every().filter(([n]) => !n.startsWith("invite")))("%s: the text body has no markup (the invitation carries typed values, tested above)", (_n, e) => {
    expect(e.text).not.toMatch(/<[a-z/][^>]*>/i);
  });

  it("with no values passed in, everything a person reads comes from the catalogue: no trip, place or person", () => {
    for (const lang of langs) {
      const c = lang === "en" ? en : esMX;
      const lines = visibleText(codeEmail(lang, "123456").html).split("\n").map((l) => l.trim()).filter(Boolean);
      expect(lines).toEqual([c.mail.code.lead, c.mail.seal, c.product, c.mail.code.heading, c.mail.code.lead, "123456", c.mail.code.note(CODE_MINUTES), c.mail.footer]); // the first is the hidden preheader
    }
  });

  it("the Spanish email is in Spanish, the English in English", () => {
    expect(codeEmail("es-MX", "123456").subject).toBe("123456 es tu código de Travelisto");
    expect(codeEmail("en", "123456").subject).toBe("123456 is your Travelisto code");
    expect(codeEmail("es-MX", "123456").html).toContain('lang="es"');
  });

  it("a notification email with no link has no button, and its title is the subject", () => {
    const e = notifyEmail("en", { title: "T", body: "B", url: null });
    expect(e.subject).toBe("T");
    expect(e.html).not.toContain("<a ");
    expect(e.text).toBe(`T\n\nB\n\n--\n${en.mail.notify.footer}\n`);
  });
});
