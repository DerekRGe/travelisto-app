/**
 * The page behind an invitation link (`/invite/<token>`, served on the trip's own address). Four answers:
 *   - signed out, a usable invitation: the sign-in form; a successful sign-in goes on to accept it (worker/sign-in-pages.ts);
 *   - signed in as the invited address: one button to join, then a welcome that opens the trip;
 *   - signed in as another address: a plain message and a way to sign out and switch;
 *   - unknown, expired, used, withdrawn, or for another trip: ONE neutral answer for all of them, so a stranger learns nothing.
 *
 * Neutral theme and "Travelisto" until the person is a member. A trip's name appears only to the account the invitation was sent to.
 */
import type { Lang } from "../src/shared/api";
import { normalizeEmail, pendingInvitationByToken } from "./accounts";
import { tripUrl } from "./account-routes";
import { helpUrlFor } from "./portal";
import { identityOf } from "./auth";
import type { Env } from "./env";
import { authText } from "./auth-instance";
import { otherLang, page, signInPage } from "./sign-in-pages";
import { turnstileSiteKey } from "./turnstile";
import { currentTrip } from "./trip-context";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Sign out (the session cookie goes), then show this page again: it then offers the sign-in form. */
const SIGN_OUT_SCRIPT = `var so=document.getElementById("signout");if(so)so.addEventListener("click",function(){fetch("/api/auth/sign-out",{method:"POST",credentials:"same-origin",headers:{"content-type":"application/json"},body:"{}"}).then(function(){location.reload()},function(){location.reload()})});`;

/** Signed in as the invited address: one tap to join, then a welcome with the way into the trip (it also opens by itself after a moment). */
const JOIN_SCRIPT = `(function(){
var d=JSON.parse(document.getElementById("page-data").textContent);var T=d.t;
var $=function(id){return document.getElementById(id)};
var st=$("status");
function say(m,k){st.textContent=m;st.setAttribute("data-kind",k||"info")}
$("join").addEventListener("click",function(){var b=$("join");b.disabled=true;b.textContent=T.accepting;say("");
  fetch("/api/invitations/"+encodeURIComponent(d.token)+"/accept",{method:"POST",credentials:"same-origin",headers:{"content-type":"application/json"},body:"{}"}).then(function(r){return r.json().catch(function(){return{}}).then(function(j){return{status:r.status,body:j}})}).then(function(r){
    if(r.status===200){var h=r.body&&r.body.hostname;var url=h&&h!==location.hostname?(location.protocol+"//"+h+(location.port&&r.body.local?":"+location.port:"")+"/"):"/";
      $("ready").hidden=true;$("welcome").hidden=false;$("open").setAttribute("href",url);$("open").focus();setTimeout(function(){location.replace(url)},2500)}
    else{b.disabled=false;b.textContent=T.join;say(r.body&&r.body.code==="wrong_account"?T.wrongAccount:T.unusable,"error")}
  },function(){b.disabled=false;b.textContent=T.join;say(T.networkError,"error")})});
})();`;

export async function invitePage(req: Request, env: Env, lang: Lang, token: string): Promise<Response> {
  const trip = currentTrip()!;
  const t = authText(lang);
  const i = t.invite;
  const [inv, who] = await Promise.all([pendingInvitationByToken(env, token), identityOf(env, req, { explicitOnly: true })]);
  if (!inv || inv.trip_id !== trip.id) {
    const portalUrl = who && env.PORTAL_HOST?.trim() ? tripUrl(req, env.PORTAL_HOST.trim()) : null;
    const body = `<h1>${esc(i.unusableHeading)}</h1>
<p>${esc(i.unusable)}</p>
${portalUrl ? `<a class="btn btn-gap" href="${esc(portalUrl)}">${esc(i.portal)}</a>` : ""}`;
    const res = page({ lang, title: i.title, body, switchHref: otherLang(req, lang) });
    return new Response(res.body, { status: 410, headers: res.headers });
  }
  if (!who) return signInPage(req, lang, { invite: token, helpHref: helpUrlFor(req, env), siteKey: turnstileSiteKey(env) });
  if (normalizeEmail(who.user.email) !== inv.email) {
    const body = `<h1>${esc(i.wrongHeading)}</h1>
<p>${esc(i.signedInAs(who.user.email))}</p>
<p>${esc(i.wrongAccount)}</p>
<button type="button" id="signout">${esc(i.signOut)}</button>`;
    return page({ lang, title: i.title, body, script: SIGN_OUT_SCRIPT, switchHref: otherLang(req, lang) });
  }
  const name = trip.settings.name;
  const body = `<section id="ready">
<h1>${esc(i.readyHeading(name))}</h1>
<p>${esc(i.readyLead(t.roles[inv.role]))}</p>
<button type="button" id="join" class="btn-gap">${esc(i.join)}</button>
</section>
<section id="welcome" hidden>
<h1>${esc(i.welcomeHeading)}</h1>
<p>${esc(i.welcomeLead(name))}</p>
<a class="btn btn-gap" id="open" href="/">${esc(i.openTrip)}</a>
</section>
<p id="status" class="status" role="status" aria-live="polite"></p>`;
  const data = { token, t: { accepting: i.accepting, join: i.join, unusable: i.unusable, wrongAccount: i.wrongAccount, networkError: t.signIn.networkError } };
  return page({ lang, title: i.title, body, script: JOIN_SCRIPT, data, switchHref: otherLang(req, lang) });
}
