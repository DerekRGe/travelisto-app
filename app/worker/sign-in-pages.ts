/**
 * The pages a person sees outside the app: sign in (email, then the emailed code), accept an invitation, "you're not on this
 * trip" and the portal's list of trips. Plain HTML in Travelisto's own theme, named "Travelisto", in the visitor's language
 * (the catalogues in src/i18n/*\/auth.ts). They name no trip except the trip names a signed-in person's own memberships list.
 *
 * CSP: one nonce'd style block and one nonce'd script block, no inline handlers (`script-src-attr 'none'`); the page's text
 * for its script is a JSON data block, which is not executed. Served `no-store`.
 */
import type { Lang } from "../src/shared/api";
import { LANGS, nativeName, shortName } from "../src/shared/languages";
import { logoSvg } from "../src/shared/brand-art";
import { themeCssForStandalonePage } from "../src/shared/theme";
import { PORTAL_THEME } from "../src/shared/theme-presets";
import doodlesSvg from "../src/shared/doodles.svg?raw";
import { portalHelp as helpEn } from "../src/i18n/en/portalHelp";
import { portalHelp as helpEs } from "../src/i18n/es-MX/portalHelp";
import { PROBLEM_MARK } from "../src/shared/problem-mark";
import { authText } from "./auth-instance";
import { CODE_MINUTES } from "./code-lifetime";
import { newNonce, signInPageCsp } from "./headers";
import { TURNSTILE_ORIGIN, TURNSTILE_SCRIPT } from "./turnstile";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
/** JSON safe inside a <script type="application/json"> block. */
const jsonForHtml = (v: unknown) => JSON.stringify(v).replaceAll("<", "\\u003c").replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029");

/** Travelisto's travel doodles behind the page (the portal's own, src/shared/doodles.svg), as a data: address (the policy allows images from data: only). */
const DOODLES = `url("data:image/svg+xml,${encodeURIComponent(doodlesSvg)}")`;

// The language switch and the quiet links are the portal's sizes (roadmap D.14, P-F31): a 32px switch of 13px words with a 44px
// touch area (src/components/ui/Segmented.tsx with `.hit`), and every quiet link at 14px, as the portal's interface text.
const CSS = `*{box-sizing:border-box}html,body{min-height:100%}
:root{--sans:"Inter Variable",Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;--serif:"Fraunces Variable",Fraunces,Georgia,"Times New Roman",serif}
body{margin:0;position:relative;isolation:isolate;background:var(--paper);color:var(--ink);font:16px/1.5 var(--sans);display:flex;align-items:center;justify-content:center;min-height:100dvh;padding:max(24px,env(safe-area-inset-top)) 20px max(24px,env(safe-area-inset-bottom))}
body::before{--doodles:${DOODLES};content:"";position:fixed;inset:0;z-index:-1;pointer-events:none;background:var(--ink);opacity:.075;-webkit-mask:var(--doodles) repeat 0 0/720px 720px;mask:var(--doodles) repeat 0 0/720px 720px}
@media (prefers-color-scheme:dark){body::before{opacity:.09}}
.shell{width:100%;max-width:400px;display:flex;flex-direction:column;gap:20px}
.brand{display:flex;align-items:center;gap:10px;font:600 21px/1.2 var(--serif);letter-spacing:-.01em}
.seal{width:36px;height:36px;display:block;flex:none}
main{display:flex;flex-direction:column;gap:14px;padding:32px 28px;border-radius:24px;background:var(--card,var(--paper));border:1px solid var(--line);box-shadow:var(--shadow-lg)}
h1{font:500 32px/1.1 var(--serif);letter-spacing:-.015em;margin:0;text-wrap:balance}
p{margin:0;color:var(--ink-2)}
label{display:block;font-weight:600;font-size:14px;margin-bottom:6px;color:var(--ink)}
input{width:100%;font:inherit;min-height:48px;padding:10px 14px;border-radius:12px;border:1px solid var(--control-edge,var(--ink-3));background:var(--card,var(--paper));color:var(--ink)}
input::placeholder{color:var(--placeholder,var(--ink-3));opacity:1}
input[aria-invalid=true]{border-color:var(--ink);box-shadow:inset 0 0 0 1px var(--ink),inset 4px 0 0 var(--ink)}
input:focus-visible,button:focus-visible,a:focus-visible{outline:3px solid var(--ink);outline-offset:2px}
button,a.btn{display:block;width:100%;min-height:48px;padding:12px 16px;border-radius:12px;border:0;background:var(--accent-fill);color:var(--on-accent);font:inherit;font-weight:600;text-align:center;text-decoration:none;cursor:pointer;transition:background-color .15s}
button:hover:not([disabled]),a.btn:hover{background:var(--accent-fill-hover,var(--accent-fill))}
button.quiet,a.quiet{display:inline-flex;align-items:center;justify-content:center;background:transparent;color:var(--ink-2);text-decoration:underline;text-underline-offset:3px;font-size:14px;font-weight:500;min-height:44px;padding:8px}
button.quiet:hover,a.quiet:hover{color:var(--ink);background:transparent}
button[disabled]{opacity:.6;cursor:default}
form,.step{display:flex;flex-direction:column;gap:14px}
.status{margin-top:8px;color:var(--ink)}
.status:empty{display:none}
.status[data-kind=error]{display:flex;align-items:flex-start;gap:6px;font-weight:600}
.status[data-kind=error]::before{content:"";flex:none;width:1.125em;height:1.125em;margin-top:.1875em;background:currentColor;-webkit-mask:${PROBLEM_MARK} center/contain no-repeat;mask:${PROBLEM_MARK} center/contain no-repeat}
.note{font-size:14px;color:var(--ink-3,var(--ink-2))}
.challenge{display:flex;justify-content:center;max-width:100%;overflow:hidden}
.challenge:empty{display:none}
.quiet-actions{display:flex;flex-direction:column;margin-top:-6px}
.top{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 12px}
.langs{display:inline-flex;margin-left:auto;padding:2px;border:1px solid var(--line);border-radius:999px;background:var(--sunken,var(--paper))}
.langs a,.langs span{position:relative;display:inline-flex;align-items:center;justify-content:center;height:32px;padding:0 12px;border-radius:999px;font-size:13px;font-weight:500;color:var(--ink-2);text-decoration:none}
.langs a::after,.langs span::after{content:"";position:absolute;inset:-6px 0}
.langs a:hover{color:var(--ink)}
.langs [aria-current]{background:var(--card,var(--paper));color:var(--ink);box-shadow:var(--shadow-card,0 1px 2px rgba(0,0,0,.12))}
ul{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:10px}
li a.row{display:flex;justify-content:space-between;gap:12px;align-items:center;padding:14px 16px;border:1px solid var(--line-strong,var(--ink-3));border-radius:12px;color:var(--ink);text-decoration:none;min-height:44px}
li a.row small{color:var(--ink-2)}
.btn-gap{margin-top:14px}
a.help-link{display:flex;align-items:center;justify-content:center;min-height:44px;color:var(--ink-2);font-size:14px;text-decoration:underline;text-underline-offset:3px}
a.help-link:hover{color:var(--ink)}
[hidden]{display:none!important}
@media (prefers-reduced-motion:reduce){*{transition:none!important}}`;

/** The language buttons beside the brand (roadmap U.2): the page's own language marked, the other a link to the same page in it (kept as `?lang=`). */
function languageSwitch(current: Lang, otherHref: string, label: string): string {
  const item = (l: Lang) => (l === current ? `<span lang="${l}" aria-current="true" aria-label="${esc(nativeName(l))}">${esc(shortName(l))}</span>` : `<a href="${esc(otherHref)}" lang="${l}" hreflang="${l}" aria-label="${esc(nativeName(l))}">${esc(shortName(l))}</a>`);
  return `<nav class="langs" aria-label="${esc(label)}">${LANGS.map(item).join("")}</nav>`;
}

export interface Frame {
  lang: Lang;
  title: string;
  body: string;
  script?: string;
  data?: unknown;
  /** The same page in the other language. */
  switchHref?: string;
  /** Load the sign-in check's widget (worker/turnstile.ts): its script with the page's nonce, and the policy allows its address. */
  challenge?: boolean;
}

export function page(f: Frame): Response {
  const nonce = newNonce();
  const t = authText(f.lang);
  const logo = logoSvg({ seal: "Tr", glyph: "var(--paper)", tile: "var(--ink)", className: "seal" });
  const html = `<!doctype html>
<html lang="${f.lang === "es-MX" ? "es-MX" : "en"}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex">
<meta name="color-scheme" content="light dark">
<title>${esc(f.title)} · ${esc(t.product)}</title>
<style nonce="${nonce}">
${themeCssForStandalonePage(PORTAL_THEME)}
${CSS}
</style>
</head>
<body>
<div class="shell">
<div class="top">
<div class="brand">${logo}<span>${esc(t.product)}</span></div>
${f.switchHref ? languageSwitch(f.lang, f.switchHref, t.signIn.languageLabel) : ""}
</div>
<main>
${f.body}
</main>
</div>
${f.data !== undefined ? `<script type="application/json" id="page-data">${jsonForHtml(f.data)}</script>` : ""}
${f.challenge ? `<script nonce="${nonce}" src="${TURNSTILE_SCRIPT}" async defer></script>` : ""}
${f.script ? `<script nonce="${nonce}">${f.script}</script>` : ""}
</body>
</html>`;
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": signInPageCsp(nonce, f.challenge ? TURNSTILE_ORIGIN : undefined) } });
}

export const otherLang = (req: Request, lang: Lang) => {
  const u = new URL(req.url);
  u.searchParams.set("lang", lang === "es-MX" ? "en" : "es-MX");
  return `${u.pathname}${u.search}`;
};

/**
 * The shared script of the sign-in and invitation pages. No framework, no inline handlers: it binds its own listeners.
 *
 * - Two steps, each with its own heading: the email step and the code step. Only one is shown, so the page has one h1 at a time.
 * - Words about a field sit under that field (`#email-msg`, `#code-msg`), linked to it by aria-describedby; an error marks the field
 *   (`aria-invalid`) and is drawn as a problem (a mark, an ink edge, words), never in a colour.
 * - "Send a new code" asks for a new code and stays on the code step; "Use a different email" is the one way back.
 * - The sign-in check (when `d.siteKey`, worker/turnstile.ts): every code request, the first and "Send a new code", runs Turnstile's widget
 *   (managed, shown only when it needs the person: `interaction-only`) for a fresh token, sends it, then resets the widget (a token works
 *   once). The widget is drawn compact when the card is narrower than its normal 300px. When it asks the person to act, the words under
 *   the field say so. If the script never loads, the request goes without a token and the server's refusal is shown.
 * - The address the code was sent to is kept for this tab (sessionStorage) while a code can still work, so changing the language
 *   (a reload) reopens the code step instead of an empty email box. Never sent anywhere, and dropped on sign-in or "Use a different email".
 * - After sign-in, `?next=` is followed only to a page of this origin (`safeNext`): a path that starts with one `/` (not `//` or `/\`),
 *   resolved against the origin the way the browser
 *   would resolve it (which drops tabs and newlines and reads `\` as `/`), and anything that lands elsewhere goes home instead
 *   (`sign-in-pages.test.ts`).
 */
const SIGN_IN_SCRIPT = `(function(){
var d=JSON.parse(document.getElementById("page-data").textContent);var T=d.t;
var $=function(id){return document.getElementById(id)};
var email="";var KEY="travelisto.sign-in";var VALID=/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/;
function remember(){try{sessionStorage.setItem(KEY,JSON.stringify({email:email,invite:d.invite,at:Date.now()}))}catch(e){}}
function forget(){try{sessionStorage.removeItem(KEY)}catch(e){}}
function recall(){try{var s=JSON.parse(sessionStorage.getItem(KEY)||"null");if(s&&typeof s.email==="string"&&VALID.test(s.email)&&s.invite===d.invite&&Date.now()-s.at<d.codeMs)return s.email}catch(e){}return""}
function say(f,msg,kind,mark){var m=$(f+"-msg"),i=$(f);m.textContent=msg||"";m.setAttribute("data-kind",kind||"info");if(kind==="error"&&mark!==false)i.setAttribute("aria-invalid","true");else i.removeAttribute("aria-invalid")}
function busy(btn,on,label){btn.disabled=on;btn.textContent=label}
function post(url,body){return fetch(url,{method:"POST",credentials:"same-origin",headers:{"content-type":"application/json"},body:JSON.stringify(body)}).then(function(r){return r.json().catch(function(){return{}}).then(function(j){return{status:r.status,body:j}})})}
function safeNext(){var n=new URLSearchParams(location.search).get("next");if(!n||n.charAt(0)!=="/"||n.charAt(1)==="/"||n.charAt(1)==="\\\\")return"/";try{var u=new URL(n,location.origin);return u.origin===location.origin?u.href:"/"}catch(e){return"/"}}
function done(){
  forget();
  if(d.invite){say("code",T.accepting);post("/api/invitations/"+encodeURIComponent(d.invite)+"/accept",{}).then(function(r){
    if(r.status===200){say("code",T.joined);location.replace(r.body&&r.body.hostname&&r.body.hostname!==location.hostname?(location.protocol+"//"+r.body.hostname+(location.port&&r.body.local?":"+location.port:"")+"/"):"/")}
    else if(r.body&&r.body.code==="wrong_account"){say("code",T.wrongAccount,"error",false);$("signout").hidden=false}
    else{say("code",T.unusable,"error",false)}
  },function(){say("code",T.networkError,"error",false)});return}
  location.replace(safeNext());
}
function showCode(){$("email-step").hidden=true;$("code-step").hidden=false;$("code-lead").textContent=T.codeLead.replace("{email}",email);$("code").value="";say("code","");remember();$("code").focus()}
function showEmail(){$("code-step").hidden=true;$("email-step").hidden=false;email="";$("email").value="";say("email","");forget();$("email").focus()}
var W=null,waiting=null,asking="email";
function settle(v){var w=waiting;waiting=null;if(w)w(v)}
function challenge(){return new Promise(function(res){
  if(!d.siteKey)return res("");
  var tries=0;
  (function go(){var ts=window.turnstile;
    if(!ts){if(++tries>100)return res("");return setTimeout(go,100)}
    waiting=res;
    try{
      if(W===null){var box=$("challenge");W=ts.render(box,{sitekey:d.siteKey,appearance:"interaction-only",execution:"execute",size:box.clientWidth<300?"compact":"flexible",language:d.lang==="es-MX"?"es":"en",
        callback:function(t){settle(t)},"error-callback":function(){settle("");return true},"timeout-callback":function(){settle("")},
        "before-interactive-callback":function(){say(asking,T.challengeShown)}})}
      ts.execute(W);
    }catch(e){settle("")}
  })();
})}
function spent(){if(W!==null&&window.turnstile){try{window.turnstile.reset(W)}catch(e){}}}
function ask(field,btn,idle,working,then){busy(btn,true,working);asking=field;
  challenge().then(function(tk){var b={email:email,type:"sign-in"};if(tk)b.turnstileToken=tk;return post("/api/auth/email-otp/send-verification-otp",b)}).then(function(r){spent();busy(btn,false,idle);
    if(r.status===200)then();
    else if(r.status===429)say(field,T.rateLimited,"error",false);
    else if(r.body&&r.body.code==="CHALLENGE_FAILED")say(field,T.challengeFailed,"error",false);
    else say(field,T.sendFailed,"error",false);
  },function(){spent();busy(btn,false,idle);say(field,T.networkError,"error",false)});
}
$("email-form").addEventListener("submit",function(e){e.preventDefault();var v=$("email").value.trim().toLowerCase();
  if(!v){say("email",T.emailMissing,"error");$("email").focus();return}
  if(!VALID.test(v)){say("email",T.emailInvalid,"error");$("email").focus();return}
  email=v;say("email","");ask("email",$("send"),T.send,T.sending,showCode);
});
$("code-form").addEventListener("submit",function(e){e.preventDefault();var otp=$("code").value.replace(/\\s+/g,"");
  if(!otp){say("code",T.codeMissing,"error");$("code").focus();return}
  var b=$("verify");busy(b,true,T.verifying);say("code","");
  post("/api/auth/sign-in/email-otp",{email:email,otp:otp}).then(function(r){
    if(r.status===200){done();return}
    busy(b,false,T.verify);
    var c=r.body&&r.body.code;
    if(r.status===429)say("code",T.rateLimited,"error",false);
    else if(c==="TOO_MANY_ATTEMPTS")say("code",T.tooManyAttempts,"error");
    else if(c==="OTP_EXPIRED")say("code",T.expiredCode,"error");
    else if(c==="INVITATION_REQUIRED")say("code",T.noAccount,"error",false);
    else if(r.status>=500)say("code",T.sendFailed,"error",false);
    else say("code",T.wrongCode,"error");
    $("code").focus();
  },function(){busy(b,false,T.verify);say("code",T.networkError,"error",false)});
});
["email","code"].forEach(function(f){$(f).addEventListener("input",function(){if($(f).getAttribute("aria-invalid"))say(f,"")})});
$("resend").addEventListener("click",function(){say("code","");ask("code",$("resend"),T.resend,T.resending,function(){$("code").value="";say("code",T.resent.replace("{email}",email));remember();$("code").focus()})});
$("other").addEventListener("click",showEmail);
var so=$("signout");if(so)so.addEventListener("click",function(){post("/api/auth/sign-out",{}).then(function(){location.reload()},function(){location.reload()})});
var back=recall();if(back){email=back;$("email").value=back;showCode()}
})();`;

/** A link to the help page (roadmap U.6), on the portal's address; nothing where the engine has none. */
const helpLink = (lang: Lang, href: string | null | undefined) => (href ? `<a class="help-link" href="${esc(href)}">${esc((lang === "es-MX" ? helpEs : helpEn).title)}</a>` : "");

/** Email, then the code. With `invite`, a successful sign-in goes on to accept that invitation. */
export function signInPage(req: Request, lang: Lang, opts: { invite?: string; helpHref?: string | null; siteKey?: string | null } = {}): Response {
  const t = authText(lang);
  const s = t.signIn;
  const body = `<section class="step" id="email-step">
<h1>${esc(opts.invite ? t.invite.title : s.heading)}</h1>
<p>${esc(s.lead)}</p>
<form id="email-form" novalidate>
<div><label for="email">${esc(s.emailLabel)}</label><input id="email" name="email" type="email" inputmode="email" autocomplete="email" autocapitalize="none" spellcheck="false" required aria-describedby="email-msg"><p id="email-msg" class="status" role="status" aria-live="polite"></p></div>
<button type="submit" id="send">${esc(s.send)}</button>
</form>
</section>
<section class="step" id="code-step" hidden>
<h1>${esc(s.codeHeading)}</h1>
<p id="code-lead"></p>
<form id="code-form" novalidate>
<div><label for="code">${esc(s.codeLabel)}</label><input id="code" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="12" required aria-describedby="code-msg code-lead"><p id="code-msg" class="status" role="status" aria-live="polite"></p></div>
<button type="submit" id="verify">${esc(s.verify)}</button>
</form>
<p class="note">${esc(s.checkSpam)}</p>
<div class="quiet-actions">
<button type="button" class="quiet" id="resend">${esc(s.resend)}</button>
<button type="button" class="quiet" id="other">${esc(s.otherEmail)}</button>
<button type="button" class="quiet" id="signout" hidden>${esc(t.invite.signOut)}</button>
</div>
</section>
${opts.siteKey ? `<div id="challenge" class="challenge"></div>` : ""}
${helpLink(lang, opts.helpHref)}`;
  const data = {
    invite: opts.invite ?? null,
    ...(opts.siteKey ? { siteKey: opts.siteKey, lang } : {}),
    codeMs: CODE_MINUTES * 60_000,
    t: { ...s, codeLead: s.codeLead("{email}"), resent: s.resent("{email}"), accepting: t.invite.accepting, joined: t.invite.joined, unusable: t.invite.unusable, wrongAccount: t.invite.wrongAccount },
  };
  return page({ lang, title: opts.invite ? t.invite.title : s.title, body, script: SIGN_IN_SCRIPT, data, switchHref: otherLang(req, lang), challenge: Boolean(opts.siteKey) });
}

/**
 * An address on the portal that is no page (an old or mistyped link): Travelisto's own page, in the visitor's language, that says so and
 * leads home: to their trips when signed in, to sign in when not. Status 404. It names no trip and does not blame the connection.
 */
export function portalNotFoundPage(req: Request, lang: Lang, opts: { signedIn: boolean; helpHref?: string | null }): Response {
  const n = authText(lang).notFound;
  const body = `<h1>${esc(n.heading)}</h1>
<p>${esc(n.body)}</p>
<a class="btn" href="/">${esc(opts.signedIn ? n.home : n.signIn)}</a>
${helpLink(lang, opts.helpHref)}`;
  const res = page({ lang, title: n.title, body, switchHref: otherLang(req, lang) });
  return new Response(res.body, { status: 404, headers: res.headers });
}

/** A signed-in account that is not a member of this trip: no sign that the trip is anything but a page with a way out. */
export function notOnTripPage(req: Request, lang: Lang, portalUrl: string | null, devBack = false): Response {
  const t = authText(lang);
  const n = t.notOnTrip;
  const body = `<h1>${esc(n.heading)}</h1>
<p>${esc(n.body)}</p>
${portalUrl ? `<a class="btn" href="${esc(portalUrl)}">${esc(n.portal)}</a>` : ""}
<button type="button" class="quiet" id="signout">${esc(n.signOut)}</button>
${devBack ? `<a class="quiet" href="/api/dev/reset">${esc(n.devBack)}</a>` : ""}`;
  const script = `document.getElementById("signout").addEventListener("click",function(){fetch("/api/auth/sign-out",{method:"POST",credentials:"same-origin",headers:{"content-type":"application/json"},body:"{}"}).then(function(){location.reload()},function(){location.reload()})});`;
  const res = page({ lang, title: n.title, body, script, switchHref: otherLang(req, lang) });
  return new Response(res.body, { status: 403, headers: res.headers });
}
