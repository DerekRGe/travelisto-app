/**
 * The document reader's PDF engine (roadmap F.5): PDF.js, in its own chunk. Only the reader loads it, and only with `import()`
 * (components/documents/DocumentPages.tsx), so neither the main bundle nor any other page carries it.
 *
 *   const pdf = await openPdf(bytes)              // parsed in PDF.js's own worker
 *   const page = await pdf.page(3)                // 1-based
 *   await page.draw(canvas, cssWidth, signal)     // the page, never recoloured
 *   await page.text(container, cssWidth)          // invisible text over it: selectable, read aloud
 *   const links = await page.links(cssWidth)      // where a tap goes: another page of the file, or an address outside it
 *   await pdf.print(onEach)                       // every page as a picture, for the laptop's Print
 *
 * The parsing runs in PDF.js's worker, a same-origin module script (`?worker`: Vite bundles it as a file under /assets/, which the
 * service worker precaches with the rest of the app). The app's CSP allows it as it stands (`worker-src 'self'`); the CSP and why it
 * needs nothing more are in docs/development/architecture.md. Drawing is on this thread, one page at a time, as each nears the screen.
 *
 * Left out, on purpose: WebAssembly image decoders (JPEG 2000) and the CJK character maps, which would be more files to serve and
 * keep offline. A PDF that needs them draws what it can; the reader's Download hands it to another app.
 */
import { GlobalWorkerOptions, getDocument, TextLayer, type PDFDocumentProxy, type PDFPageProxy } from "pdfjs-dist";
import PdfWorker from "pdfjs-dist/build/pdf.worker.min.mjs?worker";

/** A canvas larger than this many pixels is drawn at a lower density (phones refuse very large canvases, and memory is short). */
const MAX_CANVAS_PIXELS = 8_000_000;

let worker: Worker | null = null;
/** One worker for every document opened in this visit: starting it is the slow part. */
function ensureWorker() {
  if (!worker) {
    worker = new PdfWorker();
    GlobalWorkerOptions.workerPort = worker;
  }
}

/** A link on a drawn page, in CSS pixels from the page's top left. */
export interface PdfLink {
  left: number;
  top: number;
  width: number;
  height: number;
  /** Another page of this file (1-based). */
  page?: number;
  /** An address outside the file (http, https or mailto only). */
  url?: string;
}

export interface PdfPage {
  /** The page's size at scale 1 (PDF points), for its proportions. */
  width: number;
  height: number;
  draw(canvas: HTMLCanvasElement, cssWidth: number, signal?: AbortSignal): Promise<void>;
  text(container: HTMLElement, cssWidth: number): Promise<void>;
  links(cssWidth: number): Promise<PdfLink[]>;
}

export interface PdfFile {
  pages: number;
  page(n: number): Promise<PdfPage>;
  /** Every page drawn as a PNG, in order (the laptop's Print); stops early when `signal` aborts. */
  print(onPage: (url: string) => void, signal?: AbortSignal): Promise<void>;
  destroy(): void;
}

const SAFE_URL = /^(https?:|mailto:)/i;

function wrapPage(pdf: PDFDocumentProxy, p: PDFPageProxy): PdfPage {
  const base = p.getViewport({ scale: 1 });
  const viewportFor = (cssWidth: number) => p.getViewport({ scale: cssWidth / base.width });
  return {
    width: base.width,
    height: base.height,
    async draw(canvas, cssWidth, signal) {
      const viewport = viewportFor(cssWidth);
      const dpr = typeof window === "undefined" ? 1 : window.devicePixelRatio || 1;
      const ratio = Math.min(dpr, Math.sqrt(MAX_CANVAS_PIXELS / (viewport.width * viewport.height)));
      canvas.width = Math.floor(viewport.width * ratio);
      canvas.height = Math.floor(viewport.height * ratio);
      const task = p.render({ canvas, viewport, transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0] });
      const stop = () => task.cancel();
      signal?.addEventListener("abort", stop);
      try {
        await task.promise;
      } finally {
        signal?.removeEventListener("abort", stop);
      }
    },
    async text(container, cssWidth) {
      const viewport = viewportFor(cssWidth);
      container.replaceChildren();
      container.style.setProperty("--total-scale-factor", String(viewport.scale));
      await new TextLayer({ textContentSource: p.streamTextContent(), container, viewport }).render();
    },
    async links(cssWidth) {
      const viewport = viewportFor(cssWidth);
      const out: PdfLink[] = [];
      for (const a of await p.getAnnotations({ intent: "display" })) {
        if (a.subtype !== "Link" || !Array.isArray(a.rect)) continue;
        const [x1, y1] = viewport.convertToViewportPoint(a.rect[0], a.rect[1]) as [number, number];
        const [x2, y2] = viewport.convertToViewportPoint(a.rect[2], a.rect[3]) as [number, number];
        const box = { left: Math.min(x1, x2), top: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) };
        if (typeof a.url === "string" && SAFE_URL.test(a.url)) out.push({ ...box, url: a.url });
        else if (a.dest) {
          const page = await destinationPage(pdf, a.dest);
          if (page) out.push({ ...box, page });
        }
      }
      return out;
    },
  };
}

/** The page (1-based) a link inside the file goes to: a named destination or an explicit one. Null when it can't be found. */
async function destinationPage(pdf: PDFDocumentProxy, dest: unknown): Promise<number | null> {
  try {
    const explicit = typeof dest === "string" ? await pdf.getDestination(dest) : dest;
    if (!Array.isArray(explicit) || explicit.length === 0) return null;
    const target = explicit[0];
    const index = typeof target === "number" ? target : await pdf.getPageIndex(target);
    return index >= 0 && index < pdf.numPages ? index + 1 : null;
  } catch {
    return null;
  }
}

/** Parse a PDF (its bytes are copied: the caller keeps its own for Share, Download and Print). */
export async function openPdf(bytes: ArrayBuffer): Promise<PdfFile> {
  ensureWorker();
  const task = getDocument({ data: new Uint8Array(bytes.slice(0)), disableWorkerRendering: true, useWasm: false });
  const pdf = await task.promise;
  return {
    pages: pdf.numPages,
    page: async (n) => wrapPage(pdf, await pdf.getPage(n)),
    async print(onPage, signal) {
      for (let n = 1; n <= pdf.numPages && !signal?.aborted; n++) {
        const p = await pdf.getPage(n);
        // About 150 dots an inch: sharp on paper, and a 50-page document still fits in memory.
        const viewport = p.getViewport({ scale: 150 / 72 });
        const canvas = document.createElement("canvas");
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        await p.render({ canvas, viewport, intent: "print" }).promise;
        const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/png"));
        canvas.width = canvas.height = 0;
        if (blob) onPage(URL.createObjectURL(blob));
      }
    },
    destroy: () => void task.destroy(),
  };
}
