/**
 * The reader's pages (roadmap F.5; docs/evidence/F.2/reader.md, "Pages are paper on the desk"): each PDF page drawn as a sheet with the
 * document shadow on the sunken well, one under another, the width of the column (at most 52rem). Never recoloured, dark mode included.
 *
 *   <DocumentPages bytes={bytes} root={well} startPage={3} onPages={setTotal} onPage={setPage} onShown={…} onFailed={…} ref={pagesRef} />
 *   pagesRef.current?.go(5)
 *
 * PDF.js is loaded here with `import()` (src/lib/pdf.ts), so only a reader that opens a document fetches it. A page is drawn when it
 * comes within a screen of view and let go when it is far away again, so a 50-page file shows its first page at once and the rest as
 * they are scrolled to. A link inside the file scrolls to its page; a link out of it opens in a new tab. Pinch and double tap zoom (and
 * a trackpad's pinch, which arrives as a wheel with Ctrl): a pinch scales what is drawn while the fingers move, and the pages are drawn
 * again, sharp, at the new size when they lift.
 */
import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type TouchEvent as ReactTouchEvent } from "react";
import { t } from "@/i18n";
import { iconOnly } from "@/components/ui/iconOnly";
import type { PdfFile, PdfLink, PdfPage } from "@/lib/pdf";

/** The widest a page is drawn at zoom 1 (52rem). */
const MAX_WIDTH = 832;
/** The well's side margin on each side. */
const GUTTER = 8;
const MIN_ZOOM = 1;
const MAX_ZOOM = 4;
/** The least height of a link's area over a page, in CSS px (Sheet). */
const LINK_MIN = 24;
/** Where a link's area goes: its rectangle grown up and down towards LINK_MIN, each side at most half the gap to the nearest link it
 *  shares columns with on that side. */
function linkBox(l: PdfLink, all: readonly PdfLink[]): { left: number; top: number; width: number; height: number } {
  const want = Math.max(0, (LINK_MIN - l.height) / 2);
  let up = want;
  let down = want;
  for (const o of all) {
    if (o === l || o.left >= l.left + l.width || l.left >= o.left + o.width) continue;
    if (o.top + o.height <= l.top) up = Math.min(up, (l.top - (o.top + o.height)) / 2);
    else if (o.top >= l.top + l.height) down = Math.min(down, (o.top - (l.top + l.height)) / 2);
  }
  return { left: l.left, top: l.top - up, width: l.width, height: l.height + up + down };
}

const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));

export interface DocumentPagesHandle {
  /** Scroll to a page (1-based). */
  go(page: number): void;
  /** The document, once parsed (Print uses it). */
  file(): PdfFile | null;
}

interface Props {
  bytes: ArrayBuffer;
  /** The scrolling well the pages sit in. */
  root: HTMLElement | null;
  startPage?: number;
  onPages(total: number): void;
  /** The page most in view, when scrolling settles. */
  onPage(page: number): void;
  /** A page is drawn for the first time: page 1, or the page it opened at (`startPage`) in a long file. */
  onShown(): void;
  onFailed(): void;
}

export const DocumentPages = forwardRef<DocumentPagesHandle, Props>(function DocumentPages({ bytes, root, startPage = 1, onPages, onPage, onShown, onFailed }, ref) {
  const [pdf, setPdf] = useState<PdfFile | null>(null);
  const [ratios, setRatios] = useState<number[]>([]);
  const [columnWidth, setColumnWidth] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [near, setNear] = useState<ReadonlySet<number>>(new Set());
  const sheets = useRef(new Map<number, HTMLElement>());
  const stack = useRef<HTMLDivElement>(null);
  const handlers = useRef({ onPages, onPage, onShown, onFailed });
  handlers.current = { onPages, onPage, onShown, onFailed };

  // Parse the file (PDF.js comes with it, the first time).
  useEffect(() => {
    let live = true;
    let opened: PdfFile | null = null;
    setPdf(null);
    import("@/lib/pdf")
      .then(({ openPdf }) => openPdf(bytes))
      .then(async (f) => {
        opened = f;
        if (!live) return f.destroy();
        const first = await f.page(1);
        if (!live) return;
        setRatios(Array.from({ length: f.pages }, () => first.height / first.width));
        setPdf(f);
        handlers.current.onPages(f.pages);
      })
      .catch(() => live && handlers.current.onFailed());
    return () => {
      live = false;
      opened?.destroy();
    };
  }, [bytes]);

  useImperativeHandle(ref, () => ({ go: (n) => scrollTo(n), file: () => pdf }));

  // The column's width: the well's, less its margins, at most 52rem.
  useEffect(() => {
    if (!root) return;
    const measure = () => setColumnWidth(Math.max(0, Math.min(MAX_WIDTH, root.clientWidth - GUTTER * 2)));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(root);
    return () => ro.disconnect();
  }, [root]);

  const width = Math.round(columnWidth * zoom);

  const scrollTo = useCallback(
    (n: number) => {
      const el = sheets.current.get(n);
      if (root && el) root.scrollTo({ top: el.offsetTop - GUTTER, behavior: "auto" });
    },
    [root],
  );

  // Pages within a screen of view are drawn; pages more than three screens away let their drawing go.
  useEffect(() => {
    if (!root || !pdf) return;
    const update = (entries: IntersectionObserverEntry[], add: boolean) =>
      setNear((prev) => {
        const next = new Set(prev);
        for (const e of entries) {
          const n = Number((e.target as HTMLElement).dataset.page);
          if (add && e.isIntersecting) next.add(n);
          if (!add && !e.isIntersecting) next.delete(n);
        }
        return next.size === prev.size && [...next].every((n) => prev.has(n)) ? prev : next;
      });
    const draw = new IntersectionObserver((e) => update(e, true), { root, rootMargin: "100% 50%" });
    const drop = new IntersectionObserver((e) => update(e, false), { root, rootMargin: "300% 100%" });
    for (const el of sheets.current.values()) {
      draw.observe(el);
      drop.observe(el);
    }
    return () => {
      draw.disconnect();
      drop.disconnect();
    };
  }, [root, pdf]);

  // Open at the page asked for (a language switch keeps the page).
  const started = useRef(false);
  useLayoutEffect(() => {
    if (!pdf || !columnWidth || started.current) return;
    started.current = true;
    if (startPage > 1 && startPage <= pdf.pages) scrollTo(startPage);
  }, [pdf, columnWidth, startPage, scrollTo]);

  // The page most in view, once scrolling settles (not on every frame).
  useEffect(() => {
    if (!root || !pdf) return;
    let timer = 0;
    const settle = () => {
      const view = root.getBoundingClientRect();
      let best = 1;
      let most = -1;
      for (const [n, el] of sheets.current) {
        const r = el.getBoundingClientRect();
        const seen = Math.min(r.bottom, view.bottom) - Math.max(r.top, view.top);
        if (seen > most) {
          most = seen;
          best = n;
        }
      }
      handlers.current.onPage(best);
    };
    const onScroll = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(settle, 150);
    };
    settle();
    root.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.clearTimeout(timer);
      root.removeEventListener("scroll", onScroll);
    };
  }, [root, pdf]);

  // ---- zoom: a pinch scales the stack while the fingers move, then the pages are drawn again at the new size ----
  const pinch = useRef<{ dist: number; zoom: number; x: number; y: number; scale: number } | null>(null);
  const lastTap = useRef<{ at: number; x: number; y: number } | null>(null);
  /** The point (in the well's view) to keep still while the zoom changes. */
  const focus = useRef<{ x: number; y: number; from: number } | null>(null);

  const zoomTo = useCallback(
    (next: number, x: number, y: number) => {
      const z = clampZoom(next);
      if (z === zoom) return;
      focus.current = { x, y, from: zoom };
      setZoom(z);
    },
    [zoom],
  );

  // Keep the point under the fingers (or the pointer) where it was.
  useLayoutEffect(() => {
    const f = focus.current;
    if (!f || !root) return;
    focus.current = null;
    const k = zoom / f.from;
    root.scrollLeft = (root.scrollLeft + f.x) * k - f.x;
    root.scrollTop = (root.scrollTop + f.y) * k - f.y;
  }, [zoom, root]);

  const local = (clientX: number, clientY: number) => {
    const r = root?.getBoundingClientRect();
    return { x: clientX - (r?.left ?? 0), y: clientY - (r?.top ?? 0) };
  };
  const distance = (e: ReactTouchEvent) => Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);

  const onTouchStart = (e: ReactTouchEvent) => {
    if (e.touches.length !== 2) return;
    const mid = local((e.touches[0].clientX + e.touches[1].clientX) / 2, (e.touches[0].clientY + e.touches[1].clientY) / 2);
    pinch.current = { dist: distance(e), zoom, ...mid, scale: 1 };
  };
  const onTouchMove = (e: ReactTouchEvent) => {
    const p = pinch.current;
    if (!p || e.touches.length !== 2 || !stack.current || !root) return;
    p.scale = clampZoom((p.zoom * distance(e)) / p.dist) / p.zoom;
    const origin = { x: root.scrollLeft + p.x - stack.current.offsetLeft, y: root.scrollTop + p.y - stack.current.offsetTop };
    stack.current.style.transformOrigin = `${origin.x}px ${origin.y}px`;
    stack.current.style.transform = `scale(${p.scale})`;
  };
  const onTouchEnd = (e: ReactTouchEvent) => {
    const p = pinch.current;
    if (p) {
      if (e.touches.length > 0) return;
      pinch.current = null;
      if (stack.current) stack.current.style.transform = "";
      zoomTo(p.zoom * p.scale, p.x, p.y);
      lastTap.current = null;
      return;
    }
    // A double tap: in to twice the size where it was tapped, or back out.
    const touch = e.changedTouches[0];
    if (!touch || e.touches.length > 0) return;
    const now = Date.now();
    const at = local(touch.clientX, touch.clientY);
    const prev = lastTap.current;
    if (prev && now - prev.at < 300 && Math.hypot(prev.x - at.x, prev.y - at.y) < 30) {
      lastTap.current = null;
      e.preventDefault();
      zoomTo(zoom > 1 ? 1 : 2, at.x, at.y);
    } else lastTap.current = { at: now, ...at };
  };

  // A trackpad's pinch (and Ctrl with the wheel) zooms the pages, not the whole app.
  useEffect(() => {
    if (!root) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      const at = local(e.clientX, e.clientY);
      zoomTo(zoom * Math.exp(-e.deltaY / 200), at.x, at.y);
    };
    root.addEventListener("wheel", onWheel, { passive: false });
    return () => root.removeEventListener("wheel", onWheel);
  });

  const setRatio = useCallback((n: number, ratio: number) => setRatios((r) => (Math.abs((r[n - 1] ?? 0) - ratio) < 0.001 ? r : r.map((x, i) => (i === n - 1 ? ratio : x)))), []);
  const failFirst = useCallback(() => handlers.current.onFailed(), []);
  const shown = useRef(false);
  const onDrawn = useCallback((_n: number) => {
    if (!shown.current) {
      shown.current = true;
      handlers.current.onShown();
    }
  }, []);

  if (!pdf || !width) return <PageSkeletons />;
  return (
    <div
      ref={stack}
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
      className="mx-auto flex w-max flex-col gap-2 py-2"
      style={{ paddingInline: GUTTER }}
    >
      {ratios.map((ratio, i) => (
        <Sheet
          key={i + 1}
          n={i + 1}
          pdf={pdf}
          width={width}
          height={Math.round(width * ratio)}
          drawNow={near.has(i + 1)}
          onRatio={setRatio}
          onDrawn={onDrawn}
          onFailed={i === 0 ? failFirst : undefined}
          go={scrollTo}
          bind={(el) => {
            if (el) sheets.current.set(i + 1, el);
            else sheets.current.delete(i + 1);
          }}
        />
      ))}
    </div>
  );
});

/** Page-shaped placeholders while the file is parsed: A4, the column's width. */
export function PageSkeletons() {
  return (
    <div className="mx-auto flex w-full max-w-[52rem] flex-col gap-2 p-2" aria-hidden>
      <div className="skeleton aspect-[595/842] w-full rounded-none" />
      <div className="skeleton aspect-[595/842] w-full rounded-none" />
    </div>
  );
}

/** One page: a sheet of its own size, drawn while it is near the screen. */
function Sheet({
  n,
  pdf,
  width,
  height,
  drawNow,
  onRatio,
  onDrawn,
  onFailed,
  go,
  bind,
}: {
  n: number;
  pdf: PdfFile;
  width: number;
  height: number;
  drawNow: boolean;
  onRatio(n: number, ratio: number): void;
  onDrawn(n: number): void;
  onFailed?: () => void;
  go(n: number): void;
  bind(el: HTMLElement | null): void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const text = useRef<HTMLDivElement>(null);
  const [drawn, setDrawn] = useState(false);
  const [links, setLinks] = useState<PdfLink[]>([]);

  useEffect(() => {
    if (!drawNow || !canvas.current || !text.current) return;
    const ac = new AbortController();
    let page: PdfPage | null = null;
    (async () => {
      page = await pdf.page(n);
      if (ac.signal.aborted) return;
      onRatio(n, page.height / page.width);
      await page.draw(canvas.current!, width, ac.signal);
      if (ac.signal.aborted) return;
      setDrawn(true);
      onDrawn(n);
      const [found] = await Promise.all([page.links(width), page.text(text.current!, width).catch(() => {})]);
      if (!ac.signal.aborted) setLinks(found);
    })().catch(() => {
      if (!ac.signal.aborted) onFailed?.();
    });
    return () => ac.abort();
  }, [drawNow, pdf, n, width, onRatio, onDrawn, onFailed]);

  // Far from the screen: let the drawing go (a 50-page file must not hold 50 canvases).
  useEffect(() => {
    if (drawNow) return;
    if (canvas.current) canvas.current.width = canvas.current.height = 0;
    text.current?.replaceChildren();
    setLinks([]);
    setDrawn(false);
  }, [drawNow]);

  return (
    <section
      ref={bind}
      data-page={n}
      data-drawn={drawn || undefined}
      aria-label={t.documents.reader.pageLabel(n)}
      className={drawn ? "relative bg-card shadow-card" : "skeleton relative rounded-none shadow-card"}
      style={{ width, height }}
    >
      <canvas ref={canvas} aria-hidden className="absolute inset-0 size-full" />
      <div ref={text} className="pdf-text" />
      {links.map((l, i) => {
        // A link's area is the file's own rectangle, often one line of small type, grown towards 24 px (WCAG 2.5.8's floor) but never
        // past half the gap to the link above or below it, so a tap is never taken by the neighbour (linkBox); a faint accent tint on
        // press, hover and focus says it is a link (F.8). Not 44 px: a contents page's lines are closer than that.
        const box = linkBox(l, links);
        const look = "absolute rounded-sm transition-colors duration-(--motion-fast) hover:bg-accent/10 active:bg-accent/15 focus-visible:bg-accent/10 focus-visible:outline-2 focus-visible:outline-accent";
        return l.page ? (
          <button key={i} type="button" onClick={() => go(l.page!)} {...iconOnly("pageLink")} aria-label={t.documents.reader.pageLabel(l.page)} title={t.documents.reader.pageLabel(l.page)} className={look} style={box} />
        ) : (
          <a key={i} href={l.url} target="_blank" rel="noopener noreferrer" {...iconOnly("pageLink")} aria-label={t.documents.reader.linkOut(l.url ?? "")} title={l.url} className={look} style={box} />
        );
      })}
    </section>
  );
}
