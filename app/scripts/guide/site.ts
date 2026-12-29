/**
 * The pages of the field guide (roadmap O.5): an index of the flows and one page per flow, plain HTML and one stylesheet. The look follows
 * DESIGN.md's neutral roles (paper, surface, ink, muted, line, accent, positive, highlight) in light and dark; the guide is documentation
 * made from the fixture trip, so it names no trip of its own.
 */
import { escapeHtml, renderDiagram } from "./diagram";
import { type Flow, LANE_TITLES, type Step } from "./flow";
import type { FlowResult, StepResult } from "./runtime";

export const ROUTINE_LABEL = "What the routine does on its next run (simulated here).";
export const ROUTINE_DETAIL = "The routine runs in the cloud, not on this machine; the guide makes the same writes it makes, through the same Trip API, with the local token.";

export const CSS = `
:root{--paper:#f5f6f7;--surface:#fff;--ink:#14181c;--muted:#566069;--line:#dde1e5;--accent:#2a5db0;--positive:#2e6a3b;--highlight:#8a5a00;--sunken:#eceff1}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){--paper:#101315;--surface:#181c20;--ink:#eef0f2;--muted:#a3adb6;--line:#2c3238;--accent:#7ea6ec;--positive:#7cc48b;--highlight:#e0b45c;--sunken:#1f2428}}
*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--ink);font:15px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif}
a{color:var(--accent)}
.wrap{max-width:1180px;margin:0 auto;padding:24px 16px 64px}
@media (min-width:900px){.wrap{padding:40px 40px 80px}}
header.top{display:flex;flex-wrap:wrap;gap:8px 24px;align-items:baseline;border-bottom:1px solid var(--line);padding-bottom:12px;margin-bottom:24px}
header.top a.home{font-weight:600;text-decoration:none;color:var(--ink)}
h1{font-size:1.75rem;line-height:1.15;letter-spacing:-.02em;margin:0 0 8px;font-weight:600}
h2{font-size:1.2rem;margin:40px 0 12px;font-weight:600}
p.lede{color:var(--muted);max-width:62ch;margin:0 0 16px}
.flows{display:grid;gap:12px;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));list-style:none;padding:0;margin:24px 0}
.flows a{display:block;height:100%;background:var(--surface);border:1px solid var(--line);border-radius:12px;padding:16px;text-decoration:none;color:var(--ink)}
.flows a:hover{border-color:var(--muted)}
.flows strong{display:block;font-size:1.05rem;margin-bottom:4px}
.flows span{display:block;color:var(--muted);font-size:.9rem}
.flows .meta{margin-top:8px;font-size:.8rem}
.legend{display:flex;flex-wrap:wrap;gap:8px 16px;list-style:none;padding:0;margin:0 0 12px;font-size:.85rem;color:var(--muted)}
.legend li:before{content:"";display:inline-block;width:12px;height:12px;border-radius:3px;margin-right:6px;vertical-align:-1px;border:2px solid var(--c)}
.legend .l-person{--c:var(--accent)}.legend .l-app{--c:var(--muted)}.legend .l-routine{--c:var(--highlight)}.legend .l-result{--c:var(--positive)}
.legend .l-routine:before{border-style:dashed}
.diagram{overflow-x:auto;background:var(--surface);border:1px solid var(--line);border-radius:12px;padding:8px}
svg.swimlanes{display:block;max-width:none;font:13px system-ui,-apple-system,"Segoe UI",sans-serif}
.lane-band{fill:var(--surface);stroke:var(--line)}
.lane-routine .lane-band{fill:var(--sunken)}
.lane-title{fill:var(--muted);font-size:12px;font-weight:600}
.box-link{cursor:pointer}
.box rect{fill:var(--surface);stroke-width:2}
.box-person rect{stroke:var(--accent)}.box-app rect{stroke:var(--muted)}.box-routine rect{stroke:var(--highlight);stroke-dasharray:5 3}.box-result rect{stroke:var(--positive)}
.box-text{fill:var(--ink);font-size:12.5px}
.num-dot{fill:var(--ink)}.num{fill:var(--surface);font-size:11px;font-weight:700}
.arrow{fill:none;stroke:var(--muted);stroke-width:1.5}.arrowhead{fill:var(--muted)}
.box-link:hover rect,.box-link:focus rect{fill:var(--sunken)}
ol.steps{list-style:none;padding:0;margin:0;display:grid;gap:20px}
.step{background:var(--surface);border:1px solid var(--line);border-left-width:6px;border-radius:12px;padding:16px;scroll-margin-top:16px}
.step.s-person{border-left-color:var(--accent)}.step.s-app{border-left-color:var(--muted)}.step.s-routine{border-left-color:var(--highlight);border-left-style:dashed}.step.s-result{border-left-color:var(--positive)}
.step h3{margin:0 0 4px;font-size:1rem;display:flex;flex-wrap:wrap;gap:4px 10px;align-items:baseline}
.step .n{display:inline-grid;place-items:center;min-width:26px;height:26px;border-radius:13px;background:var(--ink);color:var(--surface);font-size:.8rem;font-weight:700}
.step .lane{font-size:.75rem;text-transform:none;font-weight:600;color:var(--muted)}
.step .as{font-size:.8rem;color:var(--muted)}
.step p{margin:8px 0 0;max-width:68ch}
.sim{margin-top:12px;border:1px dashed var(--highlight);border-radius:8px;padding:8px 12px;font-size:.88rem;color:var(--ink);background:var(--sunken)}
.sim strong{color:var(--highlight)}
.missing{margin-top:12px;border:1px solid var(--highlight);border-radius:8px;padding:8px 12px;font-size:.88rem;background:var(--sunken)}
.missing strong{color:var(--highlight)}
.shots{display:flex;flex-wrap:wrap;gap:16px;align-items:flex-start;margin-top:12px}
figure{margin:0}
figure img{display:block;border:1px solid var(--line);border-radius:10px;height:auto;background:var(--sunken)}
figure.phone img{width:min(100%,260px)}
figure.laptop img{width:min(100%,640px)}
figcaption{font-size:.8rem;color:var(--muted);margin-top:4px}
.report{background:var(--surface);border:1px solid var(--line);border-radius:12px;padding:12px 16px;margin:24px 0;font-size:.9rem}
footer{margin-top:48px;color:var(--muted);font-size:.85rem;border-top:1px solid var(--line);padding-top:12px}
`;

const ASK: Record<string, string> = { owner: "as the owner", traveler: "as a traveler", "traveler-2": "as another traveler", follower: "as a follower" };

const shell = (title: string, depth: 0 | 1, body: string): string => {
  const up = depth === 1 ? "../" : "";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><link rel="stylesheet" href="${up}guide.css"></head>
<body><div class="wrap"><header class="top"><a class="home" href="${up}index.html">Field guide</a><span>How a trip works, from a person's tap to what the routine does and what comes back</span></header>${body}</div></body></html>
`;
};

export const legend = (): string =>
  `<ul class="legend">${(Object.keys(LANE_TITLES) as (keyof typeof LANE_TITLES)[]).map((l) => `<li class="l-${l}">${escapeHtml(LANE_TITLES[l])}</li>`).join("")}</ul>`;

function stepHtml(step: Step, index: number, result: StepResult | undefined): string {
  const parts: string[] = [];
  parts.push(
    `<li class="step s-${step.lane}" id="step-${escapeHtml(step.id)}"><h3><span class="n">${index + 1}</span><span>${escapeHtml(step.label)}</span><span class="lane">${escapeHtml(LANE_TITLES[step.lane])}</span>${step.as ? `<span class="as">${ASK[step.as]}</span>` : ""}</h3>`,
    `<p>${escapeHtml(step.words)}</p>`,
  );
  if (step.lane === "routine") parts.push(`<div class="sim"><strong>${escapeHtml(ROUTINE_LABEL)}</strong> ${escapeHtml(ROUTINE_DETAIL)}</div>`);
  if (step.note) parts.push(`<p class="as">${escapeHtml(step.note)}</p>`);
  if (result?.status === "not-driven") parts.push(`<div class="missing"><strong>This step could not be driven.</strong> The guide made no picture for it, and its words above describe what the app is meant to do. The reason: ${escapeHtml(result.reason ?? "unknown")}</div>`);
  else if (result?.phone && result.laptop) {
    const cap = step.caption ? escapeHtml(step.caption) : "";
    parts.push(
      `<div class="shots"><figure class="phone"><img loading="lazy" src="${escapeHtml(result.phone)}" alt="${cap || escapeHtml(step.label)} on a phone"><figcaption>Phone, 390 px wide${cap ? `: ${cap}` : ""}</figcaption></figure>`,
      `<figure class="laptop"><img loading="lazy" src="${escapeHtml(result.laptop)}" alt="${cap || escapeHtml(step.label)} on a laptop"><figcaption>Laptop, 1280 px wide</figcaption></figure></div>`,
    );
  }
  parts.push("</li>");
  return parts.join("");
}

export function flowPage(result: FlowResult): string {
  const { flow } = result;
  const byId = new Map(result.steps.map((s) => [s.id, s]));
  const failed = result.steps.filter((s) => s.status === "not-driven").length;
  return shell(
    `${flow.title} - Field guide`,
    1,
    `<h1>${escapeHtml(flow.title)}</h1><p class="lede">${escapeHtml(flow.summary)}</p>
${failed ? `<div class="report"><strong>${failed} of ${flow.steps.length} steps could not be driven</strong> when this guide was built. Each says so below, and shows no picture.</div>` : ""}
<h2>The flow</h2>${legend()}<div class="diagram">${renderDiagram(flow)}</div>
<h2>The steps</h2><ol class="steps">${flow.steps.map((s, i) => stepHtml(s, i, byId.get(s.id))).join("")}</ol>
<footer>Made from the running app by <code>npm run guide</code>. The pictures are the fixture trip, which is made up.</footer>`,
  );
}

export function indexPage(results: readonly FlowResult[], builtOn: string): string {
  const items = results
    .map((r) => {
      const failed = r.steps.filter((s) => s.status === "not-driven").length;
      return `<li><a href="${escapeHtml(r.flow.id)}/index.html"><strong>${escapeHtml(r.flow.title)}</strong><span>${escapeHtml(r.flow.summary)}</span><span class="meta">${escapeHtml(r.flow.who)} - ${r.flow.steps.length} steps${failed ? ` - ${failed} not driven` : ""}</span></a></li>`;
    })
    .join("");
  return shell(
    "Field guide",
    0,
    `<h1>Field guide</h1><p class="lede">One page for each thing a person can do in the app: where they go, what the app does, what the triage routine does when it next runs, and what comes back. The pictures are taken from the running app, so this guide is rebuilt rather than kept up by hand. Built ${escapeHtml(builtOn)}.</p>
${legend()}<ul class="flows">${items}</ul>
<div class="report"><strong>About the routine lane.</strong> ${escapeHtml(ROUTINE_LABEL)} ${escapeHtml(ROUTINE_DETAIL)}</div>`,
  );
}
