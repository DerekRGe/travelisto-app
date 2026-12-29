import { describe, expect, it } from "vitest";
import { signInPage } from "./sign-in-pages";

// Where a just-signed-in person goes. The Worker sends a signed-out visit to an inner portal page to `/?next=<page>`, and the
// sign-in page's own script follows `next` once the code is accepted. It must only ever be a page of this origin (audit
// SEC-01): a link on the genuine portal must not send someone who just signed in to another site.
//
// Each case runs the page's shipped script, as served, against a small stand-in for the DOM: the address it was sent to is
// remembered (so the code step opens), the code form is submitted, the server accepts the code, and the test reads what the
// script handed to `location.replace`.
const ORIGIN = "https://travelisto.example";

type Handler = (e: { preventDefault(): void }) => void;
type El = { textContent: string; value: string; hidden: boolean; disabled: boolean; clientWidth: number; handlers: Map<string, Handler>; setAttribute(k: string, v: string): void; getAttribute(k: string): string | null; removeAttribute(k: string): void; addEventListener(t: string, f: Handler): void; focus(): void };
const el = (): El => {
  const attrs = new Map<string, string>();
  const handlers = new Map<string, Handler>();
  return { textContent: "", value: "", hidden: false, disabled: false, clientWidth: 400, handlers, setAttribute: (k, v) => void attrs.set(k, v), getAttribute: (k) => attrs.get(k) ?? null, removeAttribute: (k) => void attrs.delete(k), addEventListener: (t, f) => void handlers.set(t, f), focus: () => {} };
};

async function pageScript(): Promise<{ data: string; script: string }> {
  const html = await signInPage(new Request(`${ORIGIN}/`), "en").text();
  const data = /<script type="application\/json" id="page-data">([\s\S]*?)<\/script>/.exec(html)?.[1];
  const script = /<script nonce="[^"]+">(\(function\(\)\{[\s\S]*?\}\)\(\);)<\/script>/.exec(html)?.[1];
  if (!data || !script) throw new Error("the sign-in page's data or script was not found");
  return { data, script };
}

/** Sign in on `${ORIGIN}/${search}` (search exactly as in the address bar, already percent-encoded); returns where the browser ends up. */
async function signInFrom(search: string): Promise<string> {
  const { data, script } = await pageScript();
  const els = new Map<string, El>();
  const byId = (id: string) => {
    if (!els.has(id)) els.set(id, el());
    return els.get(id)!;
  };
  byId("page-data").textContent = data;
  const store = new Map<string, string>([["travelisto.sign-in", JSON.stringify({ email: "someone@example.com", invite: null, at: Date.now() })]]);
  const sessionStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
  const replaced: string[] = [];
  const location = { search, origin: ORIGIN, href: `${ORIGIN}/${search}`, hostname: new URL(ORIGIN).hostname, protocol: "https:", port: "", replace: (to: string) => void replaced.push(to), reload: () => {} };
  const posts: string[] = [];
  const fetch = async (url: string) => {
    posts.push(url);
    return { status: 200, json: async () => ({}) };
  };
  const run = new Function("document", "location", "fetch", "sessionStorage", "window", "URL", "URLSearchParams", script);
  run({ getElementById: byId }, location, fetch, sessionStorage, {}, URL, URLSearchParams);
  // The remembered address opened the code step; type a code and send it.
  expect(byId("code-step").hidden).toBe(false);
  byId("code").value = "123456";
  byId("code-form").handlers.get("submit")!({ preventDefault: () => {} });
  for (let i = 0; i < 10 && !replaced.length; i++) await new Promise((r) => setTimeout(r, 0));
  expect(posts).toEqual(["/api/auth/sign-in/email-otp"]);
  expect(replaced).toHaveLength(1);
  // Resolved the way the browser resolves what location.replace() is given.
  return new URL(replaced[0], location.href).href;
}

const signInWithNext = (next: string) => signInFrom(`?next=${encodeURIComponent(next)}`);

describe("sign-in page: where `?next=` sends a person after sign-in", () => {
  it("goes to the inner page it was sent from", async () => {
    expect(await signInWithNext("/admin")).toBe(`${ORIGIN}/admin`);
    expect(await signInWithNext("/admin?tab=people#top")).toBe(`${ORIGIN}/admin?tab=people#top`);
    // As the Worker writes it (worker/index.ts: `/?next=${encodeURIComponent(page)}`).
    expect(await signInFrom("?next=%2Fadmin%2Ftrips")).toBe(`${ORIGIN}/admin/trips`);
  });

  it("goes home with no `next`, or an empty or relative one", async () => {
    expect(await signInFrom("")).toBe(`${ORIGIN}/`);
    expect(await signInWithNext("")).toBe(`${ORIGIN}/`);
    expect(await signInWithNext("admin")).toBe(`${ORIGIN}/`);
  });

  // Each of these, as a raw `next`, would leave the origin if handed to location.replace() as it is.
  const OUTSIDE = [
    "//evil.example",
    "//evil.example/path",
    "/\\evil.example",
    "\\\\evil.example",
    "/\t/evil.example",
    "/\n/evil.example",
    "/\r/evil.example",
    "/\t\\evil.example",
    "/\u0000/evil.example",
    "https://evil.example/",
    "javascript:alert(1)",
    "/./\t/evil.example",
  ];
  for (const next of OUTSIDE) {
    it(`stays on this origin for next=${JSON.stringify(next)}`, async () => {
      expect(new URL(await signInWithNext(next)).origin).toBe(ORIGIN);
    });
  }

  // The same, as someone would write them in a link: percent-encoded in the address itself.
  const ENCODED = ["%2F%09%2Fevil.example", "/%09/evil.example", "/%0a/evil.example", "/%0d/evil.example", "/%5Cevil.example", "%2F%2Fevil.example", "/%2F/evil.example"];
  for (const raw of ENCODED) {
    it(`goes home for ?next=${raw}`, async () => {
      expect(await signInFrom(`?next=${raw}`)).toBe(`${ORIGIN}/`);
    });
  }

  it("refuses a network-path address even to this host, and keeps dot segments before a double slash here", async () => {
    expect(await signInWithNext("//user:pw@travelisto.example/admin")).toBe(`${ORIGIN}/`);
    expect(await signInWithNext("//travelisto.example/admin")).toBe(`${ORIGIN}/`);
    for (const next of ["/.//evil.example", "/a/..//evil.example", "/%2E//evil.example"]) expect(new URL(await signInWithNext(next)).origin).toBe(ORIGIN);
  });
});
