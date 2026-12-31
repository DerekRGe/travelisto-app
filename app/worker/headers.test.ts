import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { appCsp, HSTS, LOCKED_CSP, newNonce, NONCE_PLACEHOLDER, plainHttpAnswer, signInPageCsp, withHsts, withSecurityHeaders } from "./headers";

const csp = (r: Response) => r.headers.get("content-security-policy");
const html = (status = 200) => new Response("<!doctype html>", { status, headers: { "content-type": "text/html; charset=utf-8" } });

describe("https only", () => {
  const req = (url: string, method = "GET") => new Request(url, { method });
  it("sends a plain http read of a deployed address to the same address over https", () => {
    const r = plainHttpAnswer(req("http://trip.example.com/itinerary?day=2#x"))!;
    expect(r.status).toBe(301);
    expect(r.headers.get("location")).toMatch(/^https:\/\/trip\.example\.com\/itinerary\?day=2/);
    expect(plainHttpAnswer(req("http://trip.example.com/", "HEAD"))!.status).toBe(301);
  });
  it("refuses a write over plain http", () => {
    for (const m of ["POST", "PUT", "PATCH", "DELETE"]) expect(plainHttpAnswer(req("http://trip.example.com/api/me", m))!.status, m).toBe(403);
  });
  it("leaves https and this machine's own addresses alone", () => {
    for (const u of ["https://trip.example.com/", "http://localhost:5173/", "http://127.0.0.1:4173/", "http://second.localhost:8787/", "http://trip.test/"]) expect(plainHttpAnswer(req(u)), u).toBeNull();
  });
  it("adds HSTS to a deployed https answer only, for that hostname alone", () => {
    const on = (u: string) => withHsts(req(u), new Response("x", { status: 404 })).headers.get("strict-transport-security");
    expect(on("https://trip.example.com/")).toBe(HSTS);
    expect(HSTS).not.toMatch(/includeSubDomains|preload/i);
    for (const u of ["http://localhost:5173/", "https://trip.test/", "http://trip.example.com/"]) expect(on(u), u).toBeNull();
  });
});

describe("withSecurityHeaders", () => {
  it("keeps the policy a page already carries (the themed shell and the sign-in pages set their own nonce policy)", () => {
    const own = appCsp("abc");
    const r = withSecurityHeaders(new Response("<!doctype html>", { headers: { "content-type": "text/html", "content-security-policy": own } }), "/");
    expect(csp(r)).toBe(own);
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(r.headers.get("x-frame-options")).toBe("DENY");
    expect(r.headers.get("referrer-policy")).toBe("same-origin");
  });

  it("locks an HTML response that forgot its policy, so such a page loads and runs nothing", () => {
    expect(csp(withSecurityHeaders(html(), "/"))).toBe(LOCKED_CSP);
  });

  it("locks API answers and plain error responses", () => {
    expect(csp(withSecurityHeaders(new Response("{}", { headers: { "content-type": "application/json" } }), "/api/me"))).toBe(LOCKED_CSP);
    expect(csp(withSecurityHeaders(new Response("Locked", { status: 503 }), "/"))).toBe(LOCKED_CSP);
  });

  it("never puts a CSP on a static script, or the service worker would inherit it", () => {
    const r = withSecurityHeaders(new Response("self.x=1", { headers: { "content-type": "text/javascript" } }), "/sw.js");
    expect(csp(r)).toBeNull();
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("leaves a ticket's sandbox, cache and type headers exactly as they were", () => {
    const ticket = new Response("%PDF", { headers: { "content-type": "application/pdf", "cache-control": "private, no-store", "x-content-type-options": "nosniff", "content-security-policy": "sandbox" } });
    const r = withSecurityHeaders(ticket, "/api/attachments/a1");
    expect(csp(r)).toBe("sandbox");
    expect(r.headers.get("cache-control")).toBe("private, no-store");
    expect(r.headers.get("content-type")).toBe("application/pdf");
  });

  it("keeps a redirect and a body-less revalidation intact", () => {
    const moved = withSecurityHeaders(new Response(null, { status: 302, headers: { location: "/" } }), "/api/sign-in");
    expect([moved.status, moved.headers.get("location")]).toEqual([302, "/"]);
    expect(withSecurityHeaders(new Response(null, { status: 304 }), "/").status).toBe(304);
  });

  it("skips only the shell CSP under Vite dev, whose injected scripts it would block", () => {
    expect(csp(withSecurityHeaders(html(), "/", true))).toBeNull();
    expect(withSecurityHeaders(html(), "/", true).headers.get("x-frame-options")).toBe("DENY");
    expect(csp(withSecurityHeaders(new Response("{}"), "/api/x", true))).toBe(LOCKED_CSP);
  });
});

describe("the nonce policy", () => {
  const nonce = newNonce();
  const parsed = (p: string) => Object.fromEntries(p.split("; ").map((d) => [d.split(" ")[0], d.split(" ").slice(1).join(" ")]));

  it("allows inline script and style only by this response's nonce: no unsafe-inline, no unsafe-eval, no hash", () => {
    const p = appCsp(nonce);
    expect(p).not.toContain("unsafe-inline");
    expect(p).not.toContain("unsafe-eval");
    expect(p).not.toContain("sha256-");
    const d = parsed(p);
    expect(d["script-src"]).toBe(`'self' 'nonce-${nonce}'`);
    expect(d["style-src"]).toBe(`'self' 'nonce-${nonce}'`);
    expect(d["script-src-attr"]).toBe("'none'");
    expect(d["style-src-attr"]).toBe("'none'");
    expect(d["default-src"]).toBe("'none'");
    expect(d["frame-ancestors"]).toBe("'none'");
    expect(d["frame-src"]).toBe("https://www.tiktok.com");
  });

  it("the document reader needs nothing more: PDF.js's worker is a script from this origin, and nothing runs from a blob or WebAssembly (F.5)", () => {
    const d = parsed(appCsp(nonce));
    // src/lib/pdf.ts starts the worker from /assets/ (Vite's `?worker`), so 'self' covers it; no blob: worker, no frame to print through.
    expect(d["worker-src"]).toBe("'self'");
    expect(d["script-src"]).not.toContain("wasm-unsafe-eval");
    expect(d["script-src"]).not.toContain("blob:");
    expect(d["frame-src"]).not.toContain("'self'");
    // A page is printed from pictures of it (blob: images), and its fonts come in as FontFace data, not as fetched files.
    expect(d["img-src"]).toBe("'self' data: blob:");
  });

  it("the sign-in pages' policy names the nonce for one style and one script, allows no inline handler and calls only its own origin", () => {
    const p = signInPageCsp(nonce);
    expect(p).not.toContain("unsafe-inline");
    expect(p).not.toContain("unsafe-eval");
    expect(parsed(p)["style-src"]).toBe(`'nonce-${nonce}'`);
    expect(parsed(p)["script-src"]).toBe(`'nonce-${nonce}'`);
    expect(parsed(p)["script-src-attr"]).toBe("'none'");
    expect(parsed(p)["connect-src"]).toBe("'self'");
    expect(parsed(p)["default-src"]).toBe("'none'");
    expect(parsed(p)["frame-ancestors"]).toBe("'none'");
  });

  it("a nonce is 128 random bits and never repeats", () => {
    const seen = new Set(Array.from({ length: 50 }, newNonce));
    expect(seen.size).toBe(50);
    expect(atob(nonce)).toHaveLength(16);
  });

  it("the source shell has no hand-written hash-allowed block left: every inline script is the bootstrap or a data block", () => {
    const source = readFileSync(join(import.meta.dirname, "..", "index.html"), "utf8");
    const inline = [...source.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].filter((m) => !/\ssrc=/.test(m[0].split(">")[0]));
    expect(inline).toHaveLength(2);
    expect(inline.some((m) => m[0].includes('type="application/json"'))).toBe(true);
    expect(NONCE_PLACEHOLDER).toBe("__CSP_NONCE__");
  });
});
