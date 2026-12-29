/**
 * Every static page the public brand/ Worker serves, as { file in brand/public: HTML }. Pure, so
 * scripts/brand-pages.test.ts can check the committed files are current and build-brand-pages.ts can write them.
 *
 *   index.html        the trip-neutral help page (help.example.test): sign in, Home Screen, the family tabs
 * (The Access-era "not on the list" and "signed out" pages are gone with Access: the Worker's own sign-in pages replace them, worker/sign-in-pages.ts.)
 */
import { en } from "../src/i18n/en";
import { esMX } from "../src/i18n/es-MX";
import type { Catalog } from "../src/i18n/en";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { LucideIcon } from "lucide-react";
import { BookOpen, CalendarDays, Clock, Ellipsis, EllipsisVertical, Images, Map as MapIcon, Share, SquarePlus } from "lucide-react";

export const APP_URL = "https://trip.example.test";

/** The family tabs in the order app/nav.ts shows them (FAMILY_TABS_AFTER). The test keeps this in step with nav.ts. */
export const HELP_TAB_ORDER = ["home", "itinerary", "journal", "map", "keepsake"] as const satisfies readonly (keyof Catalog["help"]["around"]["tabs"])[];
/** Tabs that only exist once the trip is over. */
export const AFTER_ONLY_TABS: ReadonlySet<string> = new Set(["keepsake"]);

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** A lucide icon as static SVG: decorative, since the words beside it always name the thing. */
const svg = (icon: LucideIcon, size = 20) => renderToStaticMarkup(createElement(icon, { size, strokeWidth: 1.75, "aria-hidden": true, focusable: false }));

/** The icon each family tab shows in the app's tab bar. help-page.test.ts keeps these the same as nav.ts. */
export const HELP_TAB_ICONS: Record<(typeof HELP_TAB_ORDER)[number], LucideIcon> = {
  home: Clock,
  itinerary: CalendarDays,
  journal: BookOpen,
  keepsake: Images,
  map: MapIcon,
};

/** The buttons a Home Screen step can show with {name}: iPhone Share, ⋯ and Add to Home Screen, Android's ⋮. */
export const STEP_ICONS: Record<string, LucideIcon> = { share: Share, more: Ellipsis, add: SquarePlus, menu: EllipsisVertical };

/** A step's words, with each {icon} drawn as a small key like the button the reader is looking for. */
function stepText(step: string): string {
  return esc(step).replace(/\{(\w+)\}/g, (_, name: string) => {
    const icon = STEP_ICONS[name];
    if (!icon) throw new Error(`help step uses unknown icon {${name}}: ${step}`);
    return `<span class="key">${svg(icon, 18)}</span>`;
  });
}

const steps = (list: readonly string[]) => `<ol class="steps">${list.map((s) => `<li>${stepText(s)}</li>`).join("")}</ol>`;

/** The app's own name for a family tab, so the help page never drifts from the tab bar. */
const tabLabel = (c: Catalog, key: (typeof HELP_TAB_ORDER)[number]) => (key === "home" ? c.family.nav.now : c.shell.nav[key].label);

function helpSection(c: Catalog, id: string, lang: string): string {
  const h = c.help;
  const part = (slug: string) => `${id}-${slug}`;
  const sections: [string, string][] = [
    ["sign-in", h.signIn.title],
    ["home-screen", h.homeScreen.title],
    ["around", h.around.title],
    ["privacy", h.privacy.title],
  ];
  const heading = (slug: string, title: string) => `<h2 id="${part(slug)}-h">${esc(title)}</h2>`;
  const tabs = HELP_TAB_ORDER.map(
    (k) => `<li><span class="tab-icon">${svg(HELP_TAB_ICONS[k], 22)}</span><div><p class="tab-name"><b>${esc(tabLabel(c, k))}</b>${
      AFTER_ONLY_TABS.has(k) ? ` <span class="when">${esc(h.around.afterTrip)}</span>` : ""
    }</p><p>${esc(h.around.tabs[k])}</p></div></li>`,
  ).join("");
  return `<article id="${id}" lang="${lang}" aria-labelledby="${id}-title">
<h1 id="${id}-title">${esc(h.heading)}</h1>
<p class="lede">${esc(h.lede)}</p>
<nav class="toc" aria-labelledby="${part("toc")}"><p class="toc-label" id="${part("toc")}">${esc(h.contents)}</p><ol>${sections.map(([slug, title]) => `<li><a href="#${part(slug)}">${esc(title)}</a></li>`).join("")}</ol></nav>
<section id="${part("sign-in")}" aria-labelledby="${part("sign-in")}-h">
${heading("sign-in", h.signIn.title)}
${steps(h.signIn.steps)}
<p class="aside">${esc(h.signIn.noCode)}</p>
<p class="aside">${esc(h.signIn.again)}</p>
</section>
<section id="${part("home-screen")}" aria-labelledby="${part("home-screen")}-h">
${heading("home-screen", h.homeScreen.title)}
<p>${esc(h.homeScreen.why)}</p>
<div class="platforms">
<section class="platform" aria-labelledby="${part("iphone")}-h">
<h3 id="${part("iphone")}-h">${esc(h.homeScreen.iphone.title)}</h3>
${steps(h.homeScreen.iphone.steps)}
<p class="note">${esc(h.homeScreen.iphone.note)}</p>
</section>
<section class="platform" aria-labelledby="${part("android")}-h">
<h3 id="${part("android")}-h">${esc(h.homeScreen.android.title)}</h3>
${steps(h.homeScreen.android.steps)}
</section>
</div>
</section>
<section id="${part("around")}" aria-labelledby="${part("around")}-h">
${heading("around", h.around.title)}
<p>${esc(h.around.lede)}</p>
<ul class="tabs">${tabs}</ul>
<p>${esc(h.around.settings)}</p>
</section>
<section id="${part("privacy")}" aria-labelledby="${part("privacy")}-h">
${heading("privacy", h.privacy.title)}
<p>${esc(h.privacy.body)}</p>
</section>
<p class="ask">${esc(h.questions)}</p>
</article>`;
}

/**
 * Shows only the reader's language: a link to #es or #en, or else the browser's first English or Spanish
 * language. Without JavaScript both languages show, English first, and the switch links jump between them.
 */
const LANGUAGE_SCRIPT = `(function(){var d=document.documentElement;function pick(){var h=location.hash,l=/^#es/.test(h)?"es":/^#en/.test(h)?"en":null;if(!l){var ls=navigator.languages&&navigator.languages.length?navigator.languages:[navigator.language||""];for(var i=0;i<ls.length&&!l;i++){var x=String(ls[i]).toLowerCase();if(x.indexOf("es")===0)l="es";else if(x.indexOf("en")===0)l="en"}}l=l||"en";d.setAttribute("data-lang",l);d.lang=l==="es"?"es-MX":"en";var a=document.querySelectorAll(".lang a");for(var j=0;j<a.length;j++){if(a[j].getAttribute("data-lang")===l)a[j].setAttribute("aria-current","true");else a[j].removeAttribute("aria-current")}return l}pick();addEventListener("hashchange",function(){var h=location.hash;pick();if(h==="#es"||h==="#en")scrollTo(0,0)})})();`;

/** The help page: English and Mexican Spanish (we can't know a signed-out reader's language), one shown at a time. */
export function helpPage(): string {
  const langLink = (c: Catalog, id: string, lang: string) => `<a href="#${id}" lang="${lang}" hreflang="${lang}" data-lang="${id}">${esc(c.help.languageName)}</a>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#f7f3ea" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#141311" media="(prefers-color-scheme: dark)">
<title>${esc(en.help.title)} · ${esc(esMX.help.title)}</title>
<style>
:root{--paper:#f7f3ea;--card:#fffdf7;--edge:#ddd4c2;--hair:#e7dfcf;--ink:#1d1b17;--ink-2:#45403a;--ink-3:#5f584c;--link:#1d5a85;--chip:#ece5d6;
--display:"Iowan Old Style","Palatino Linotype",Palatino,Georgia,serif;--sans:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,system-ui,sans-serif;color-scheme:light}
@media (prefers-color-scheme:dark){:root{--paper:#141311;--card:#1d1b18;--edge:#3f3a33;--hair:#2c2925;--ink:#efe8da;--ink-2:#cfc6b5;--ink-3:#a9a090;--link:#8fc6ee;--chip:#2c2925;color-scheme:dark}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;text-size-adjust:100%}
@media (prefers-reduced-motion:no-preference){html{scroll-behavior:smooth}}
body{margin:0;background:var(--paper);color:var(--ink);font:17px/1.6 var(--sans);
padding:max(16px,env(safe-area-inset-top)) max(20px,env(safe-area-inset-right)) max(40px,env(safe-area-inset-bottom)) max(20px,env(safe-area-inset-left))}
.wrap{max-width:680px;margin:0 auto}
a{color:var(--link);text-underline-offset:.18em}
a:focus-visible{outline:3px solid var(--link);outline-offset:2px;border-radius:6px}
p{margin:10px 0;color:var(--ink-2)}
b{color:var(--ink);font-weight:600}
svg{display:block;flex:none}
.lang{display:flex;justify-content:flex-end;margin:0 0 24px}
.lang div{display:flex;gap:4px;padding:4px;border:1px solid var(--edge);border-radius:999px;background:var(--card)}
.lang a{display:flex;align-items:center;min-height:44px;padding:0 18px;border-radius:999px;color:var(--ink);text-decoration:none;font-weight:600;font-size:16px}
.lang a[aria-current]{background:var(--ink);color:var(--paper)}
[data-lang=en] #es,[data-lang=es] #en{display:none}
:root:not([data-lang]) article+article{border-top:1px solid var(--edge);margin-top:56px;padding-top:40px}
h1{font:600 clamp(30px,7vw,40px)/1.15 var(--display);margin:0 0 12px;letter-spacing:-.01em;text-wrap:balance}
h2{font:600 24px/1.25 var(--display);margin:0 0 12px;text-wrap:balance}
h3{font-size:18px;line-height:1.3;margin:0 0 12px}
.lede{font-size:19px;line-height:1.55;color:var(--ink-2);margin:0 0 24px}
.toc{margin:0 0 8px}
.toc ol{list-style:none;margin:0;padding:0;border-top:1px solid var(--hair)}
.toc li{border-bottom:1px solid var(--hair)}
.toc-label{margin:0 0 4px;font-size:13px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--ink-3)}
/* Plain links, not rows with chevrons: a chevron reads as "opens here" (an accordion), and these jump down the page. */
.toc a{display:flex;align-items:center;min-height:48px;padding:4px 2px;color:var(--link);font-weight:500;text-decoration:underline;text-decoration-thickness:1px}
.toc a:hover{text-decoration-thickness:2px}
article>section{padding-top:40px;scroll-margin-top:16px}
.steps{list-style:none;counter-reset:step;margin:4px 0 16px;padding:0}
.steps li{counter-increment:step;position:relative;padding:4px 0 4px 48px;margin:0 0 14px;min-height:34px;color:var(--ink)}
.steps li::before{content:counter(step);position:absolute;left:0;top:0;width:34px;height:34px;border-radius:50%;border:1px solid var(--edge);background:var(--card);display:flex;align-items:center;justify-content:center;font-weight:600;font-size:16px;color:var(--ink)}
.key{display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;margin:-4px 2px;vertical-align:middle;border:1px solid var(--edge);border-radius:8px;background:var(--card);color:var(--link)}
.aside,.note{font-size:16px;color:var(--ink-3)}
.platforms{display:grid;gap:16px;margin-top:20px}
.platform{background:var(--card);border:1px solid var(--hair);border-radius:16px;padding:20px 18px 8px}
.platform .note{margin:-4px 0 16px}
.tabs{list-style:none;margin:16px 0;padding:0;border-top:1px solid var(--hair)}
.tabs li{display:flex;gap:14px;align-items:flex-start;padding:14px 0;border-bottom:1px solid var(--hair)}
.tabs p{margin:0}
.tab-name{margin-bottom:2px!important}
.tab-icon{display:flex;align-items:center;justify-content:center;width:44px;height:44px;border-radius:12px;background:var(--chip);color:var(--ink);flex:none}
.when{display:inline-block;margin-left:6px;padding:1px 10px;border-radius:999px;background:var(--chip);font-size:14px;color:var(--ink-2);vertical-align:1px}
.ask{margin-top:40px;padding-top:20px;border-top:1px solid var(--hair);font-family:var(--display);font-size:20px;color:var(--ink)}
@media (min-width:760px){body{padding-top:40px}.wrap{max-width:820px}article{display:grid;grid-template-columns:200px 1fr;column-gap:56px}
article>*{grid-column:2}article>.toc{grid-column:1;grid-row:1/span 7;align-self:start;position:sticky;top:24px;margin-top:8px}
.platforms{grid-template-columns:1fr 1fr}.platform .steps li{font-size:16px}}
</style>
</head>
<body>
<div class="wrap">
<nav class="lang" aria-label="${esc(en.help.chooseLanguage)} · ${esc(esMX.help.chooseLanguage)}"><div>${langLink(en, "en", "en")}${langLink(esMX, "es", "es-MX")}</div></nav>
<main>
${helpSection(en, "en", "en")}
${helpSection(esMX, "es", "es-MX")}
</main>
</div>
<script>${LANGUAGE_SCRIPT}</script>
</body>
</html>
`;
}

export function brandPages(): Record<string, string> {
  return {
    "index.html": helpPage(),
  };
}
