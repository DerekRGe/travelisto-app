/**
 * Every email the Worker sends is built here: one layout (logo row, heading, lead, the main thing, a note, a footer line),
 * with an HTML body and a plain-text body that say the same things in the same order. Design and rules: docs/development/email-design.md.
 *
 * - No words live in this file: they come from the interface catalogues (src/i18n/<lang>/auth.ts → `mail`), in the
 *   recipient's language. A trip's name, an inviter's name, a role and a date arrive as values and are HTML-escaped here.
 * - No images, no remote resources: the logo is a table cell with the seal letters. Colours come from PORTAL_THEME.
 * - Tables and inline styles, at most 600 px wide; one <style> block, for dark mode and the phone width only.
 * - Pure: nothing here reads the environment, sends anything or logs anything.
 */
import { auth as en } from "../src/i18n/en/auth";
import { auth as esMX } from "../src/i18n/es-MX/auth";
import type { Lang } from "../src/shared/api";
import { PORTAL_THEME } from "../src/shared/theme-presets";
import { CODE_MINUTES } from "./code-lifetime";

const catalogue = (lang: Lang) => (lang === "es-MX" ? esMX : en);

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

/** The one main thing an email carries: a code, or a button (its link is also written out below it). */
export type EmailMain = { kind: "code"; code: string } | { kind: "button"; label: string; url: string } | null;

export interface EmailContent {
  lang: Lang;
  subject: string;
  heading: string;
  lead: string;
  main: EmailMain;
  /** Empty for none. */
  note: string;
  footer: string;
}

export const escapeHtml = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const L = PORTAL_THEME.light;
const D = PORTAL_THEME.dark;
const HEADING_FONT = "Fraunces,Georgia,'Times New Roman',serif";
const BODY_FONT = "Inter,-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const MONO_FONT = "'SF Mono',SFMono-Regular,Menlo,Consolas,'Courier New',monospace";

const DARK_CSS = `@media (prefers-color-scheme: dark){.bg{background:${D.paper} !important}.card{background:${D.surface} !important;border-color:${D.line} !important}.ink{color:${D.ink} !important}.muted{color:${D.muted} !important}.tile{background:${D.accent} !important;color:${D.paper} !important}.sunk{background:${D.paper} !important;border-color:${D.line} !important}.btn{background:${D.accent} !important}.btn a{color:${D.paper} !important}}@media (max-width:620px){.card{padding:28px 22px !important}.code{font-size:30px !important;letter-spacing:6px !important}}`;

const para = (cls: string, color: string, size: number, margin: string, inner: string) =>
  `<p class="${cls}" style="margin:${margin};font-family:${BODY_FONT};font-size:${size}px;line-height:1.55;color:${color};">${inner}</p>`;

function mainHtml(main: NonNullable<EmailMain>): string {
  if (main.kind === "code")
    return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td class="sunk ink code" align="center" style="background:${L.paper};border:1px solid ${L.line};border-radius:12px;padding:18px 12px;font-family:${MONO_FONT};font-size:32px;font-weight:700;letter-spacing:8px;color:${L.ink};">${escapeHtml(main.code)}</td></tr></table>`;
  const url = escapeHtml(main.url);
  return (
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td class="btn" align="center" height="44" style="background:${L.accent};border-radius:10px;height:44px;">` +
    `<a href="${url}" style="display:inline-block;padding:12px 22px;font-family:${BODY_FONT};font-size:16px;font-weight:600;line-height:20px;color:${L.paper};text-decoration:none;">${escapeHtml(main.label)}</a></td></tr></table>` +
    para("muted", L.muted, 13, "14px 0 0", `<a href="${url}" style="color:${L.muted};word-break:break-all;">${url}</a>`)
  );
}

/** One layout for every email: the HTML body and the plain-text body, in the same order. */
export function renderEmail(c: EmailContent): RenderedEmail {
  const m = catalogue(c.lang);
  const parts = [
    `<h1 class="ink" style="margin:0 0 12px;font-family:${HEADING_FONT};font-size:26px;line-height:1.25;font-weight:600;color:${L.ink};">${escapeHtml(c.heading)}</h1>`,
    para("ink", L.ink, 16, "0 0 24px", escapeHtml(c.lead)),
    ...(c.main ? [mainHtml(c.main)] : []),
    ...(c.note ? [para("muted", L.muted, 14, "24px 0 0", escapeHtml(c.note))] : []),
  ];
  const html = `<!doctype html>
<html lang="${c.lang === "es-MX" ? "es" : "en"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><title>${escapeHtml(c.subject)}</title><style>${DARK_CSS}</style></head>
<body class="bg" style="margin:0;padding:0;background:${L.paper};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;font-size:1px;line-height:1px;color:${L.paper};">${escapeHtml(c.lead)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="bg" style="background:${L.paper};"><tr><td align="center" style="padding:32px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;">
<tr><td style="padding:0 4px 20px;"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
<td class="tile" width="40" height="40" align="center" valign="middle" style="width:40px;height:40px;background:${L.accent};border-radius:10px;color:${L.paper};font-family:${BODY_FONT};font-size:16px;font-weight:700;">${escapeHtml(m.mail.seal)}</td>
<td class="ink" style="padding-left:10px;font-family:${HEADING_FONT};font-size:21px;font-weight:600;color:${L.ink};">${escapeHtml(m.product)}</td>
</tr></table></td></tr>
<tr><td class="card" style="background:${L.surface};border:1px solid ${L.line};border-radius:16px;padding:36px 36px 32px;">
${parts.join("\n")}
</td></tr>
<tr><td class="muted" style="padding:20px 4px 0;font-family:${BODY_FONT};font-size:12px;line-height:1.5;color:${L.muted};">${escapeHtml(c.footer)}</td></tr>
</table></td></tr></table></body></html>`;
  const main = c.main ? (c.main.kind === "code" ? c.main.code : `${c.main.label}: ${c.main.url}`) : null;
  const text = [c.heading, c.lead, main, c.note || null, `--\n${c.footer}`].filter((x): x is string => x !== null).join("\n\n") + "\n";
  return { subject: c.subject, html, text };
}

/** The sign-in code email. The expiry is the code's real lifetime (CODE_MINUTES), not a second copy. */
export function codeEmail(lang: Lang, code: string): RenderedEmail {
  const m = catalogue(lang).mail;
  return renderEmail({ lang, subject: m.code.subject(code), heading: m.code.heading, lead: m.code.lead, main: { kind: "code", code }, note: m.code.note(CODE_MINUTES), footer: m.footer });
}

/** The invitation email: who invited, to which trip, as what, the link, and the date it works until (an ISO instant). */
export function inviteEmail(lang: Lang, v: { by: string; trip: string; role: string; link: string; expiresAt: string }): RenderedEmail {
  const m = catalogue(lang).mail;
  const date = new Intl.DateTimeFormat(lang === "es-MX" ? "es-MX" : "en-AU", { dateStyle: "long", timeZone: "UTC" }).format(new Date(v.expiresAt));
  return renderEmail({
    lang,
    subject: m.invite.subject(v.by, v.trip),
    heading: m.invite.heading(v.trip),
    lead: m.invite.lead(v.by, v.role),
    main: { kind: "button", label: m.invite.button, url: v.link },
    note: m.invite.note(date),
    footer: m.footer,
  });
}

/** A notification's email: its own title and sentence (already in the person's language), a button to open it when there is a link, and the notification footer. */
export function notifyEmail(lang: Lang, v: { title: string; body: string; url: string | null }): RenderedEmail {
  const m = catalogue(lang).mail;
  return renderEmail({ lang, subject: v.title, heading: v.title, lead: v.body, main: v.url ? { kind: "button", label: m.notify.open, url: v.url } : null, note: "", footer: m.notify.footer });
}
