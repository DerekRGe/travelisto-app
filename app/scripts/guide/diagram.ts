/**
 * The swimlane diagram of a flow (roadmap O.5): four lanes, one row each, the steps in order from left to right as boxes, an arrow from each
 * step to the next. Plain inline SVG with no script and no library; every colour is a class the page's stylesheet sets for light and dark.
 */
import { type Flow, LANE_TITLES, LANES, type Lane } from "./flow";

export const GEOMETRY = { label: 168, col: 168, box: 144, boxH: 72, lane: 96, pad: 16, top: 8 } as const;
const LINE_CHARS = 20;

export const escapeHtml = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** A label cut into lines of about LINE_CHARS characters at spaces (a word longer than a line stays whole). At most three lines. */
export function wrapLabel(text: string): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line && `${line} ${word}`.length > LINE_CHARS) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  return lines.slice(0, 3);
}

/** The box of the step at `index`, in the lane's row: top-left corner. */
export function boxAt(index: number, lane: Lane): { x: number; y: number } {
  const g = GEOMETRY;
  return { x: g.label + index * g.col + (g.col - g.box) / 2, y: g.top + LANES.indexOf(lane) * g.lane + (g.lane - g.boxH) / 2 };
}

export function renderDiagram(flow: Flow): string {
  const g = GEOMETRY;
  const width = g.label + flow.steps.length * g.col + g.pad;
  const height = g.top * 2 + LANES.length * g.lane;
  const parts: string[] = [];
  parts.push(
    `<svg class="swimlanes" role="img" aria-labelledby="diagram-title-${flow.id}" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">`,
    `<title id="diagram-title-${flow.id}">${escapeHtml(`${flow.title}: ${flow.steps.map((s, i) => `${i + 1}, ${LANE_TITLES[s.lane]}: ${s.label}`).join("; ")}`)}</title>`,
    `<defs><marker id="arrow-${flow.id}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" class="arrowhead"/></marker></defs>`,
  );
  for (const [i, lane] of LANES.entries()) {
    const y = g.top + i * g.lane;
    parts.push(
      `<g class="lane lane-${lane}" data-lane="${lane}">`,
      `<rect class="lane-band" x="0" y="${y}" width="${width}" height="${g.lane}"/>`,
      `<text class="lane-title" x="${g.pad / 2}" y="${y + g.lane / 2 - ((wrapLabel(LANE_TITLES[lane]).length - 1) * 8)}" dominant-baseline="middle">${wrapLabel(LANE_TITLES[lane]).map((l, k) => `<tspan x="${g.pad / 2}" dy="${k === 0 ? 0 : 16}">${escapeHtml(l)}</tspan>`).join("")}</text>`,
      "</g>",
    );
  }
  // Arrows first, so the boxes sit over their ends.
  for (let i = 0; i + 1 < flow.steps.length; i++) {
    const a = boxAt(i, flow.steps[i].lane);
    const b = boxAt(i + 1, flow.steps[i + 1].lane);
    const x1 = a.x + g.box;
    const y1 = a.y + g.boxH / 2;
    const x2 = b.x;
    const y2 = b.y + g.boxH / 2;
    const mid = (x1 + x2) / 2;
    parts.push(`<path class="arrow" data-from="${escapeHtml(flow.steps[i].id)}" data-to="${escapeHtml(flow.steps[i + 1].id)}" d="M${x1} ${y1} C${mid} ${y1} ${mid} ${y2} ${x2 - 2} ${y2}" marker-end="url(#arrow-${flow.id})"/>`);
  }
  for (const [i, s] of flow.steps.entries()) {
    const { x, y } = boxAt(i, s.lane);
    const lines = wrapLabel(s.label);
    const first = y + g.boxH / 2 - ((lines.length - 1) * 8) - 2;
    parts.push(
      `<a href="#step-${escapeHtml(s.id)}" class="box-link"><g class="box box-${s.lane}${s.lane === "routine" ? " simulated" : ""}" data-step="${escapeHtml(s.id)}" data-lane="${s.lane}">`,
      `<rect x="${x}" y="${y}" width="${g.box}" height="${g.boxH}" rx="8"/>`,
      `<circle class="num-dot" cx="${x + 2}" cy="${y + 2}" r="10"/>`,
      `<text class="num" x="${x + 2}" y="${y + 2}" text-anchor="middle" dominant-baseline="central">${i + 1}</text>`,
      `<text class="box-text" x="${x + g.box / 2}" y="${first}" text-anchor="middle">${lines.map((l, k) => `<tspan x="${x + g.box / 2}" dy="${k === 0 ? 0 : 16}">${escapeHtml(l)}</tspan>`).join("")}</text>`,
      "</g></a>",
    );
  }
  parts.push("</svg>");
  return parts.join("");
}
