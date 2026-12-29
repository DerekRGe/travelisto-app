/**
 * The fixture trip's made-up documents (roadmap F.5): small PDFs the browser journeys upload and read in the document reader.
 *
 *   npx tsx scripts/fixture-documents.ts      writes fixtures/documents/*.pdf (the same bytes on every run)
 *
 *   sample-guide.en.pdf      5 pages: a contents page whose lines jump to the four sections, each section linking back to it
 *   sample-guide.es-MX.pdf   the same guide in Spanish, page for page
 *   long-sample.en.pdf       50 pages, English only: the reader must show the first page at once and draw the rest as they are scrolled to
 *
 * Nothing here is about a real trip: no place, person or booking. The PDFs are written by hand (one font, no images, plain content
 * streams), so they stay a few kilobytes and need no library to make.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const OUT = resolve(import.meta.dirname, "..", "..", "fixtures", "documents");
const W = 595;
const H = 842;

/** A line of text on a page; `link` makes it jump to that page (1-based) or open that address. */
interface Line {
  text: string;
  size?: number;
  link?: number | string;
}
interface Sheet {
  lines: Line[];
}

/** PDF string escaping, with Latin-1 letters (accents, ñ) as octal codes in the font's WinAnsi encoding. */
function pdfString(s: string): string {
  let out = "";
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (ch === "(" || ch === ")" || ch === "\\") out += `\\${ch}`;
    else if (c < 128) out += ch;
    else if (c < 256) out += `\\${c.toString(8).padStart(3, "0")}`;
    else throw new Error(`Not in WinAnsi: ${ch}`);
  }
  return `(${out})`;
}

function buildPdf(sheets: Sheet[]): Buffer {
  // Objects: 1 catalog, 2 pages, 3 font, then per page: the page, its content, and its links.
  const objects: string[] = [];
  const pageIds: number[] = [];
  let next = 4;
  const plan = sheets.map((sheet) => {
    const page = next++;
    const content = next++;
    const links = sheet.lines.filter((l) => l.link !== undefined).map(() => next++);
    pageIds.push(page);
    return { sheet, page, content, links };
  });
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[2] = `<< /Type /Pages /Count ${sheets.length} /Kids [${pageIds.map((p) => `${p} 0 R`).join(" ")}] >>`;
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
  for (const { sheet, page, content, links } of plan) {
    let y = H - 90;
    const ops: string[] = ["0.2 0.2 0.2 rg"];
    const annots: string[] = [];
    let n = 0;
    for (const line of sheet.lines) {
      const size = line.size ?? 14;
      ops.push(`BT /F1 ${size} Tf 72 ${y} Td ${pdfString(line.text)} Tj ET`);
      if (line.link !== undefined) {
        const rect = `[66 ${y - 6} ${W - 66} ${y + size + 4}]`;
        const action = typeof line.link === "number" ? `/Dest [${pageIds[line.link - 1]} 0 R /XYZ 0 ${H} null]` : `/A << /S /URI /URI ${pdfString(line.link)} >>`;
        objects[links[n++]] = `<< /Type /Annot /Subtype /Link /Rect ${rect} /Border [0 0 0] ${action} >>`;
        annots.push(`${links[n - 1]} 0 R`);
      }
      y -= size * 2;
    }
    // A plain frame, so a drawn page is easy to tell from an empty one.
    ops.push("0.6 0.6 0.6 RG 1 w 48 48 499 746 re S");
    const stream = ops.join("\n");
    objects[content] = `<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`;
    objects[page] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 3 0 R >> >> /Contents ${content} 0 R${annots.length ? ` /Annots [${annots.join(" ")}]` : ""} >>`;
  }
  let body = "%PDF-1.4\n%\xe2\xe3\xcf\xd3\n";
  const offsets: number[] = [];
  for (let i = 1; i < objects.length; i++) {
    offsets[i] = Buffer.byteLength(body, "latin1");
    body += `${i} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(body, "latin1");
  body += `xref\n0 ${objects.length}\n0000000000 65535 f \n${offsets
    .slice(1)
    .map((o) => `${String(o).padStart(10, "0")} 00000 n \n`)
    .join("")}trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, "latin1");
}

/** The guide in one language: a contents page and four sections. */
function guide(w: { title: string; contents: string; back: string; more: string; sections: [string, string[]][] }): Sheet[] {
  const contents: Sheet = {
    lines: [
      { text: w.title, size: 22 },
      { text: w.contents, size: 16 },
      ...w.sections.map(([name], i) => ({ text: `${i + 1}. ${name} . . . . . ${i + 2}`, link: i + 2 })),
      { text: w.more, size: 11, link: "https://example.org/" },
    ],
  };
  return [contents, ...w.sections.map(([name, body], i) => ({ lines: [{ text: `${i + 1}. ${name}`, size: 20 }, ...body.map((text) => ({ text, size: 12 })), { text: w.back, size: 12, link: 1 }] }))];
}

const EN = guide({
  title: "Sample guide",
  contents: "Contents",
  back: "Back to the contents",
  more: "More reading (opens a web page)",
  sections: [
    ["Before you go", ["Check that your passport is valid.", "Tell your bank you are travelling.", "Save the app to your home screen."]],
    ["What to pack", ["A light jacket for the evenings.", "Comfortable shoes for walking.", "A charger and an adapter."]],
    ["At the airport", ["Arrive two hours before the flight.", "Keep your documents in one place.", "Meet the group at the gate."]],
    ["Getting around", ["Buses run every twenty minutes.", "Keep some coins for the ticket machine.", "Ask the group before you take a taxi."]],
  ],
});

const ES = guide({
  title: "Guía de ejemplo",
  contents: "Contenido",
  back: "Volver al contenido",
  more: "Más para leer (abre una página web)",
  sections: [
    ["Antes de salir", ["Revisa que tu pasaporte esté vigente.", "Avisa a tu banco que vas a viajar.", "Guarda la app en tu pantalla de inicio."]],
    ["Qué empacar", ["Una chamarra ligera para las noches.", "Zapatos cómodos para caminar.", "Un cargador y un adaptador."]],
    ["En el aeropuerto", ["Llega dos horas antes del vuelo.", "Lleva tus documentos en un solo lugar.", "Nos vemos en la sala de abordar."]],
    ["Para moverse", ["Los camiones pasan cada veinte minutos.", "Lleva monedas para la máquina de boletos.", "Pregunta al grupo antes de tomar un taxi."]],
  ],
});

const LONG: Sheet[] = Array.from({ length: 50 }, (_, i) => ({
  lines: [
    { text: `Long sample document: page ${i + 1} of 50`, size: 18 },
    ...Array.from({ length: 12 }, (_, j) => ({ text: `Line ${j + 1} of a made-up page, written only to have something to draw.`, size: 11 })),
  ],
}));

mkdirSync(OUT, { recursive: true });
const files: [string, Sheet[]][] = [
  ["sample-guide.en.pdf", EN],
  ["sample-guide.es-MX.pdf", ES],
  ["long-sample.en.pdf", LONG],
];
for (const [name, sheets] of files) {
  const bytes = buildPdf(sheets);
  writeFileSync(join(OUT, name), bytes);
  console.log(`${name}: ${sheets.length} pages, ${bytes.length} bytes`);
}
