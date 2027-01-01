/** Notifications: who may reach the settings, opt-in, dedupe, dead devices, the email fallback and family privacy. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { byEmail, byId, byName, familyReaders, notify, type NotifyMessage, travelerRecipients, travelersExceptId } from "./notify";
import { saveAccountLang, userByEmail } from "./accounts";
import { browserKeys, decryptPush } from "./push-test-utils";
import { createHarness, type Harness } from "./test-harness";
import { b64url } from "./webpush";

let h: Harness;
let vapid: { VAPID_PUBLIC_KEY: string; VAPID_PRIVATE_KEY: string; VAPID_SUBJECT: string };
let pushes: { url: string; headers: Headers; body: Uint8Array<ArrayBuffer> }[];
let pushStatus: number;
/** A push service's answer for one device, when it differs from `pushStatus`. */
const statusFor = new Map<string, number>();
const devices = new Map<string, Awaited<ReturnType<typeof browserKeys>>>();

const MUM = "mum@example.com";
const msg = (over: Partial<NotifyMessage> = {}): NotifyMessage => ({
  to: [byName("Blair")],
  kind: "approval",
  title: { en: "New proposal", "es-MX": "Nueva propuesta" },
  body: "Swap the 27th and 28th",
  url: "/approvals",
  dedupe: `approval:${Math.random()}`,
  ...over,
});

async function subscribe(as: string, device: string, known?: Awaited<ReturnType<typeof browserKeys>>) {
  const keys = known ?? (await browserKeys());
  const endpoint = `https://fcm.googleapis.com/fcm/send/${device}`;
  devices.set(endpoint, keys);
  const res = await h.call("PUT", "/api/notify/subscription", { endpoint, keys: { p256dh: keys.p256dh, auth: keys.authB64 }, label: "Phone" }, { as });
  expect(res.status).toBe(200);
  return endpoint;
}
const optIn = (as: string, kinds?: Record<string, { enabled: boolean; channel?: string }>) => h.call("PUT", "/api/notify/prefs", { enabled: true, ...(kinds ? { kinds } : {}) }, { as });
async function readPush(i = 0) {
  const p = pushes[i];
  return JSON.parse((await decryptPush(p.body, devices.get(p.url)!)).text);
}
const logRows = async () => (await h.tripDb.prepare("SELECT dedupe,user_id,status,channel FROM notify_log").all()).results;

beforeAll(async () => {
  // A trip that offers Spanish: a language kept on the account is used only where the trip offers it (langFor, worker/notify.ts).
  h = await createHarness({ settings: { languages: ["en", "es-MX"] } });
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  vapid = {
    VAPID_PUBLIC_KEY: b64url(new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer)),
    VAPID_PRIVATE_KEY: ((await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey).d!,
    VAPID_SUBJECT: "mailto:trip@example.com",
  };
}, 60_000);
afterAll(async () => {
  await h?.dispose();
});
beforeEach(async () => {
  await h.reset();
  for (const t of ["push_subscriptions", "notify_prefs", "notify_log", "user_prefs"]) await h.tripDb.prepare(`DELETE FROM ${t}`).run();
  Object.assign(h.env, vapid, { SEND_EMAIL: undefined, NOTIFY_FROM: undefined, APP_URL: undefined, PREVIEW: undefined });
  pushes = [];
  pushStatus = 201;
  statusFor.clear();
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    pushes.push({ url, headers: new Headers(init?.headers), body: new Uint8Array(init?.body as Uint8Array<ArrayBuffer>) });
    return new Response(null, { status: statusFor.get(url) ?? pushStatus });
  });
});

describe("settings routes", () => {
  it("a traveler sees the public key, every kind, and only their own devices", async () => {
    await subscribe("blair@example.com", "blair-phone");
    await subscribe("casey@example.com", "casey-phone");
    const res = await h.call("GET", "/api/notify", undefined, { as: "blair@example.com" });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ configured: true, public_key: vapid.VAPID_PUBLIC_KEY, email_fallback: false, prefs: { enabled: false, kinds: {} } });
    expect(res.json.kinds).toContain("approval");
    expect(res.json.subscriptions.map((s: { endpoint: string }) => s.endpoint)).toEqual(["https://fcm.googleapis.com/fcm/send/blair-phone"]);
  });

  it("a missing or mangled key turns push off, and only the administrator is told which one (never the value)", async () => {
    const good = { ...vapid };
    try {
      // Pasted with its label, as scripts/vapid.ts prints it; an empty subject.
      Object.assign(h.env, { VAPID_PUBLIC_KEY: `VAPID_PUBLIC_KEY=${good.VAPID_PUBLIC_KEY}`, VAPID_SUBJECT: "  " });
      const admin = await h.call("GET", "/api/notify", undefined, { as: "alex@example.com" });
      expect(admin.json).toMatchObject({ configured: false, public_key: null, setup_problems: ["VAPID_PUBLIC_KEY:malformed", "VAPID_SUBJECT:missing"] });
      expect(JSON.stringify(admin.json)).not.toContain(good.VAPID_PUBLIC_KEY);
      const other = await h.call("GET", "/api/notify", undefined, { as: "blair@example.com" });
      expect(other.json.configured).toBe(false);
      expect(other.json.setup_problems).toBeUndefined();
      Object.assign(h.env, { ...good, VAPID_SUBJECT: "someone at example dot com" });
      expect((await h.call("GET", "/api/notify", undefined, { as: "alex@example.com" })).json.setup_problems).toEqual(["VAPID_SUBJECT:malformed"]);
    } finally {
      Object.assign(h.env, good);
    }
    const ok = await h.call("GET", "/api/notify", undefined, { as: "alex@example.com" });
    expect(ok.json.configured).toBe(true);
    expect(ok.json.setup_problems).toBeUndefined();
  });

  it("only a platform admin is told which server setting is missing and how to set it; a trip owner is not (roadmap D.14, O-F11)", async () => {
    const good = { ...vapid };
    try {
      Object.assign(h.env, { VAPID_PUBLIC_KEY: undefined });
      // Alex owns the trip and holds platform.admin: the operator's details.
      const admin = await h.call("GET", "/api/notify", undefined, { as: "alex@example.com" });
      expect(admin.json).toMatchObject({ configured: false, setup_problems: ["VAPID_PUBLIC_KEY:missing"], setup_command: expect.stringContaining("secret put") });
      // Blair made an owner of this trip, with no platform grant: told only that push is off (the page says it in plain words).
      await h.db.prepare("UPDATE trip_members SET role='owner' WHERE trip_id='fixture' AND user_id=?").bind(h.id("Blair")).run();
      const owner = await h.call("GET", "/api/notify", undefined, { as: "blair@example.com" });
      expect(owner.status).toBe(200);
      expect(owner.json.configured).toBe(false);
      const body = JSON.stringify(owner.json);
      expect(body).not.toContain("VAPID");
      expect(body).not.toContain("wrangler");
      expect(body).not.toContain("secret put");
      expect(owner.json.setup_problems).toBeUndefined();
      expect(owner.json.setup_command).toBeUndefined();
      // The owner's role is what /api/me reports, so the page knows to give them the plain line.
      expect((await h.call("GET", "/api/me", undefined, { as: "blair@example.com" })).json.admin).toBe(true);
    } finally {
      Object.assign(h.env, good);
    }
  });

  it("says not configured, and refuses a test, without keys", async () => {
    Object.assign(h.env, { VAPID_PUBLIC_KEY: undefined });
    const res = await h.call("GET", "/api/notify", undefined, { as: "blair@example.com" });
    expect(res.json).toMatchObject({ configured: false, public_key: null });
    expect((await h.call("POST", "/api/notify/test", undefined, { as: "blair@example.com" })).status).toBe(503);
  });

  it("family members reach their own settings, for journal posts only, and nothing else new", async () => {
    const res = await h.call("GET", "/api/notify", undefined, { as: MUM });
    expect(res.status).toBe(200);
    expect(res.json.kinds).toEqual(["journal-post"]);
    await subscribe(MUM, "mum-phone");
    expect((await optIn(MUM, { "journal-post": { enabled: true } })).status).toBe(200);
    expect((await optIn(MUM, { approval: { enabled: true } })).status).toBe(400);
    expect((await h.call("POST", "/api/notify/test", undefined, { as: MUM })).json.sent).toBe("push");
    // Still shut out of the people layer, and of anything that only looks like the notify routes.
    expect((await h.call("GET", "/api/state", undefined, { as: MUM })).status).toBe(403);
    expect((await h.call("GET", "/api/notify/log", undefined, { as: MUM })).status).toBe(403);
  });

  it("only takes known push services and well-formed keys", async () => {
    const keys = await browserKeys();
    const put = (endpoint: string, p256dh = keys.p256dh) => h.call("PUT", "/api/notify/subscription", { endpoint, keys: { p256dh, auth: keys.authB64 } }, { as: "blair@example.com" });
    expect((await put("https://example.com/push")).status).toBe(400);
    expect((await put("http://fcm.googleapis.com/fcm/send/x")).status).toBe(400);
    expect((await put("https://fcm.googleapis.com/fcm/send/x", "short")).status).toBe(400);
    expect((await put("https://fcm.googleapis.com/fcm/send/x")).status).toBe(200);
  });

  it("a device registered again by another account belongs to them alone (R3)", async () => {
    const endpoint = await subscribe("blair@example.com", "shared-phone");
    await subscribe("casey@example.com", "shared-phone", devices.get(endpoint)); // the browser keeps its keys with its endpoint
    expect((await h.tripDb.prepare("SELECT user_id FROM push_subscriptions WHERE endpoint=?").bind(endpoint).all()).results).toEqual([{ user_id: h.id("Casey") }]);
  });

  it("someone who knows another person's endpoint, but not the keys that device made, cannot take it", async () => {
    const endpoint = await subscribe("blair@example.com", "blair-phone");
    const mine = devices.get(endpoint)!;
    const other = await browserKeys();
    const row = () => h.tripDb.prepare("SELECT user_id, p256dh, auth, label FROM push_subscriptions WHERE endpoint=?").bind(endpoint).first();
    const before = await row();
    for (const keys of [{ p256dh: other.p256dh, auth: other.authB64 }, { p256dh: mine.p256dh, auth: other.authB64 }, { p256dh: other.p256dh, auth: mine.authB64 }])
      expect((await h.call("PUT", "/api/notify/subscription", { endpoint, keys, label: "Taken" }, { as: "casey@example.com" })).status).toBe(409);
    expect(await row()).toEqual(before);
    // The owner of the device may still change its keys.
    expect((await h.call("PUT", "/api/notify/subscription", { endpoint, keys: { p256dh: other.p256dh, auth: other.authB64 } }, { as: "blair@example.com" })).status).toBe(200);
    expect(await row()).toMatchObject({ user_id: h.id("Blair"), p256dh: other.p256dh });
  });

  it("removes only your own device", async () => {
    const endpoint = await subscribe("blair@example.com", "blair-phone");
    await h.call("DELETE", "/api/notify/subscription", { endpoint }, { as: "casey@example.com" });
    expect((await h.tripDb.prepare("SELECT COUNT(*) n FROM push_subscriptions").first())?.n).toBe(1);
    await h.call("DELETE", "/api/notify/subscription", { endpoint }, { as: "blair@example.com" });
    expect((await h.tripDb.prepare("SELECT COUNT(*) n FROM push_subscriptions").first())?.n).toBe(0);
  });

  it("saves the master switch and per-kind choices", async () => {
    const res = await optIn("blair@example.com", { "wrap-up": { enabled: false }, approval: { enabled: true, channel: "email" } });
    expect(res.json).toEqual({ enabled: true, kinds: { "wrap-up": { enabled: false, channel: "auto" }, approval: { enabled: true, channel: "email" } } });
    expect((await h.call("PUT", "/api/notify/prefs", { kinds: { nope: { enabled: true } } }, { as: "blair@example.com" })).status).toBe(400);
  });
});

describe("the offer to turn notifications on", () => {
  it("remembers Not now per person, only ever counting up, and never as a notification switch", async () => {
    const as = "blair@example.com";
    expect(((await h.call("GET", "/api/notify", undefined, { as })).json as { prompt_dismissals: number }).prompt_dismissals).toBe(0);
    expect((await h.call("PUT", "/api/notify/prompt", { dismissals: 2 }, { as })).json).toEqual({ prompt_dismissals: 2 });
    expect((await h.call("PUT", "/api/notify/prompt", { dismissals: 1 }, { as })).json).toEqual({ prompt_dismissals: 2 });
    expect((await h.call("PUT", "/api/notify/prompt", { dismissals: 3 }, { as })).status).toBe(400);
    const state = (await h.call("GET", "/api/notify", undefined, { as })).json as { prompt_dismissals: number; prefs: unknown };
    expect(state.prompt_dismissals).toBe(2);
    expect(state.prefs).toEqual({ enabled: false, kinds: {} });
    // Someone else's count is their own.
    expect(((await h.call("GET", "/api/notify", undefined, { as: "casey@example.com" })).json as { prompt_dismissals: number }).prompt_dismissals).toBe(0);
  });
});

describe("notify()", () => {
  it("does nothing at all without VAPID keys", async () => {
    await subscribe("blair@example.com", "blair-phone");
    await optIn("blair@example.com");
    Object.assign(h.env, { VAPID_PRIVATE_KEY: undefined });
    expect(await h.inTrip(() => notify(h.env, msg()))).toEqual({ sent: [], skipped: [] });
    expect(pushes).toHaveLength(0);
    expect(await logRows()).toEqual([]);
  });

  it("does nothing on a read-only preview", async () => {
    await subscribe("blair@example.com", "blair-phone");
    await optIn("blair@example.com");
    Object.assign(h.env, { PREVIEW: "1" });
    expect((await h.inTrip(() => notify(h.env, msg()))).sent).toEqual([]);
    expect(pushes).toHaveLength(0);
  });

  it("is opt-in: nothing until the master switch is on, and a kind can be switched off", async () => {
    await subscribe("blair@example.com", "blair-phone");
    expect((await h.inTrip(() => notify(h.env, msg()))).skipped).toEqual([{ to: "blair@example.com", reason: "opted-out" }]);
    await optIn("blair@example.com", { approval: { enabled: false } });
    expect((await h.inTrip(() => notify(h.env, msg()))).skipped[0].reason).toBe("opted-out");
    expect((await h.inTrip(() => notify(h.env, msg({ kind: "question" })))).sent).toEqual([{ email: "blair@example.com", channel: "push" }]);
    expect(pushes).toHaveLength(1);
  });

  it("pushes an encrypted, VAPID-signed message in the person's language", async () => {
    await h.call("PUT", "/api/me/prefs", { lang: "es-MX" }, { as: "blair@example.com" });
    await subscribe("blair@example.com", "blair-phone");
    await optIn("blair@example.com");
    await h.inTrip(() => notify(h.env, msg({ dedupe: "approval:cs-1", url: "https://evil.example/x" })));
    expect(pushes[0].url).toBe("https://fcm.googleapis.com/fcm/send/blair-phone");
    expect(pushes[0].headers.get("content-encoding")).toBe("aes128gcm");
    expect(pushes[0].headers.get("authorization")).toMatch(new RegExp(`^vapid t=.+, k=${vapid.VAPID_PUBLIC_KEY}$`));
    // An off-site address never reaches the device: it opens the app instead.
    expect(await readPush()).toEqual({ title: "Nueva propuesta", body: "Swap the 27th and 28th", url: "/", kind: "approval", tag: "approval:cs-1" });
  });

  it("writes in the account's language to a person who chose none in this trip, and the trip's own choice wins", async () => {
    const send = vi.fn(async () => ({ messageId: "m1" }));
    Object.assign(h.env, { SEND_EMAIL: { send }, NOTIFY_FROM: "trip@example.com", APP_URL: "https://trip.example/" });
    const casey = (await userByEmail(h.env, "casey@example.com"))!.id;
    try {
      // The portal's choice (account_prefs), and no row in this trip's user_prefs: what the app shows them is Spanish.
      await saveAccountLang(h.env, casey, "es-MX");
      await optIn("casey@example.com");
      await h.inTrip(() => notify(h.env, msg({ to: [byName("Casey")], dedupe: "approval:lang-1" })));
      const first = (send.mock.calls[0] as unknown[])[0] as { subject: string; text: string };
      expect(first.subject).toBe("Nueva propuesta");
      expect(first.text).toContain("Ajustes → Notificaciones");

      await subscribe("casey@example.com", "casey-phone");
      await h.inTrip(() => notify(h.env, msg({ to: [byName("Casey")], dedupe: "approval:lang-2" })));
      expect((await readPush()).title).toBe("Nueva propuesta");

      // "Send a test" from Settings says it in the same language.
      expect((await h.call("POST", "/api/notify/test", undefined, { as: "casey@example.com" })).json.sent).toBe("push");
      expect((await readPush(1)).title).toBe("Las notificaciones están activadas");

      // English picked inside the trip: that is the answer here, whatever the account says.
      await h.call("PUT", "/api/me/prefs", { lang: "en" }, { as: "casey@example.com" });
      await h.inTrip(() => notify(h.env, msg({ to: [byName("Casey")], dedupe: "approval:lang-3" })));
      expect((await readPush(2)).title).toBe("New proposal");
      expect((await h.call("POST", "/api/notify/test", undefined, { as: "casey@example.com" })).json.sent).toBe("push");
      expect((await readPush(3)).title).toBe("Notifications are on");
    } finally {
      await h.env.DB.prepare("DELETE FROM account_prefs WHERE user_id=?").bind(casey).run();
    }
  });

  it("the message a traveler shares with a follower who joined is in the language on the follower's account", async () => {
    const added = await h.call("POST", "/api/family", { email: "tia@example.com", name: "Tia" }, { as: "blair@example.com" });
    expect(added.status, added.text).toBe(200);
    expect((await h.call("POST", `/api/family/${added.json.id}/approve`, undefined, { as: "casey@example.com" })).status).toBe(200);
    expect((await h.joinAs("tia@example.com")).status).toBe(200);
    const tia = (await userByEmail(h.env, "tia@example.com"))!.id;
    try {
      // No language was asked for with the invitation and none picked in the trip: English, until the account says otherwise.
      expect((await h.call("POST", `/api/family/${added.json.id}/invite`, undefined, { as: "blair@example.com" })).json.lang).toBe("en");
      await saveAccountLang(h.env, tia, "es-MX");
      const again = await h.call("POST", `/api/family/${added.json.id}/invite`, undefined, { as: "blair@example.com" });
      expect(again.json.lang).toBe("es-MX");
      expect(again.json.text).toContain("pantalla de inicio");
    } finally {
      await h.env.DB.prepare("DELETE FROM account_prefs WHERE user_id=?").bind(tia).run();
    }
  });

  it("sends each event to each person once", async () => {
    await subscribe("blair@example.com", "blair-phone");
    await subscribe("casey@example.com", "casey-phone");
    await optIn("blair@example.com");
    await optIn("casey@example.com");
    const m = msg({ to: [byName("Blair"), byEmail("blair@example.com"), byName("Casey")], dedupe: "approval:once" });
    const first = await h.inTrip(() => notify(h.env, m));
    expect(first.sent.map((s) => s.email).sort()).toEqual(["blair@example.com", "casey@example.com"]);
    const again = await h.inTrip(() => notify(h.env, m));
    expect(again.sent).toEqual([]);
    expect(again.skipped.map((s) => s.reason)).toEqual(["already-sent", "already-sent"]);
    expect(pushes).toHaveLength(2);
    expect(await logRows()).toHaveLength(2);
  });

  it("removes a device the push service says is gone, and retries a failed event later", async () => {
    const endpoint = await subscribe("blair@example.com", "blair-phone");
    await optIn("blair@example.com");
    pushStatus = 500;
    const m = msg({ dedupe: "approval:retry" });
    expect((await h.inTrip(() => notify(h.env, m))).skipped[0].reason).toBe("failed");
    expect((await h.tripDb.prepare("SELECT fail_count FROM push_subscriptions WHERE endpoint=?").bind(endpoint).first())?.fail_count).toBe(1);
    pushStatus = 410;
    expect((await h.inTrip(() => notify(h.env, m))).skipped[0].reason).toBe("failed");
    expect((await h.tripDb.prepare("SELECT COUNT(*) n FROM push_subscriptions").first())?.n).toBe(0);
    // No devices left and no email sender: nothing to send with.
    expect((await h.inTrip(() => notify(h.env, msg()))).skipped[0].reason).toBe("no-channel");
  });

  it("falls back to a plain-text email in the person's language when push isn't working", async () => {
    const send = vi.fn(async () => ({ messageId: "m1" }));
    Object.assign(h.env, { SEND_EMAIL: { send }, NOTIFY_FROM: "trip@example.com", APP_URL: "https://trip.example/" });
    await h.call("PUT", "/api/me/prefs", { lang: "es-MX" }, { as: "casey@example.com" });
    await optIn("casey@example.com");
    expect((await h.inTrip(() => notify(h.env, msg({ to: [byName("Casey")] })))).sent).toEqual([{ email: "casey@example.com", channel: "email" }]);
    expect(send).toHaveBeenCalledTimes(1);
    const mail = (send.mock.calls[0] as unknown[])[0] as { from: string; to: string; subject: string; text: string };
    expect(mail).toMatchObject({ from: "trip@example.com", to: "casey@example.com", subject: "Nueva propuesta" });
    expect(mail.text).toContain("Ábrelo: https://trip.example/approvals");
    expect(mail.text).toContain("Ajustes → Notificaciones");

    // A working device means no email.
    await subscribe("casey@example.com", "casey-phone");
    expect((await h.inTrip(() => notify(h.env, msg({ to: [byName("Casey")] })))).sent[0].channel).toBe("push");
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("links the email to the trip's own address when the deployment sets none", async () => {
    const send = vi.fn(async () => ({ messageId: "m1" }));
    Object.assign(h.env, { SEND_EMAIL: { send }, NOTIFY_FROM: "trip@example.com" });
    await optIn("casey@example.com");
    expect((await h.inTrip(() => notify(h.env, msg({ to: [byName("Casey")] })))).sent[0].channel).toBe("email");
    const mail = (send.mock.calls[0] as unknown[])[0] as { text: string };
    expect(mail.text).toContain("https://trip.test/approvals");
  });

  it("emails instead when every device is gone or refuses ('auto'), and not when the person chose push only", async () => {
    const send = vi.fn(async () => ({ messageId: "m1" }));
    Object.assign(h.env, { SEND_EMAIL: { send }, NOTIFY_FROM: "trip@example.com" });
    await subscribe("blair@example.com", "blair-phone");
    await optIn("blair@example.com");
    // The only device answers 410: it is removed, and the email goes out in the same send.
    pushStatus = 410;
    expect(await h.inTrip(() => notify(h.env, msg({ dedupe: "approval:gone" })))).toEqual({ sent: [{ email: "blair@example.com", channel: "email" }], skipped: [] });
    expect(send).toHaveBeenCalledTimes(1);
    expect((await h.tripDb.prepare("SELECT COUNT(*) n FROM push_subscriptions").first())?.n).toBe(0);
    expect(await logRows()).toEqual([{ dedupe: "approval:gone", user_id: h.id("Blair"), status: "sent", channel: "email" }]);
    // A device that refuses (400) stays, counted, and the email still goes out.
    const endpoint = await subscribe("blair@example.com", "blair-phone-2");
    pushStatus = 400;
    expect((await h.inTrip(() => notify(h.env, msg()))).sent).toEqual([{ email: "blair@example.com", channel: "email" }]);
    expect(send).toHaveBeenCalledTimes(2);
    expect((await h.tripDb.prepare("SELECT fail_count FROM push_subscriptions WHERE endpoint=?").bind(endpoint).first())?.fail_count).toBe(1);
    // Push only, by the person's own choice for this kind: no email, and the send is failed.
    await optIn("blair@example.com", { approval: { enabled: true, channel: "push" } });
    expect((await h.inTrip(() => notify(h.env, msg()))).skipped).toEqual([{ to: "blair@example.com", reason: "failed" }]);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("one device refusing while another accepts is a push: no email, and each device's count is kept", async () => {
    const send = vi.fn(async () => ({ messageId: "m1" }));
    Object.assign(h.env, { SEND_EMAIL: { send }, NOTIFY_FROM: "trip@example.com" });
    const laptop = await subscribe("blair@example.com", "blair-laptop");
    const phone = await subscribe("blair@example.com", "blair-phone");
    await optIn("blair@example.com");
    statusFor.set(phone, 400);
    const count = async (endpoint: string) => (await h.tripDb.prepare("SELECT fail_count, failed_at, last_ok_at FROM push_subscriptions WHERE endpoint=?").bind(endpoint).first<{ fail_count: number; failed_at: string | null; last_ok_at: string | null }>())!;
    for (const n of [1, 2]) {
      expect((await h.inTrip(() => notify(h.env, msg()))).sent).toEqual([{ email: "blair@example.com", channel: "push" }]);
      expect((await count(phone)).fail_count).toBe(n);
    }
    expect(send).not.toHaveBeenCalled();
    expect(await count(phone)).toMatchObject({ last_ok_at: null });
    expect((await count(phone)).failed_at).toBeTruthy();
    expect(await count(laptop)).toMatchObject({ fail_count: 0, failed_at: null });
    expect((await count(laptop)).last_ok_at).toBeTruthy();
    // The device accepts again: its count starts over.
    statusFor.delete(phone);
    await h.inTrip(() => notify(h.env, msg()));
    expect((await count(phone)).fail_count).toBe(0);
  });

  it("family members only ever get journal posts they can read", async () => {
    await subscribe(MUM, "mum-phone");
    await optIn(MUM);
    // Even with a preference row written behind the API's back, a traveler kind never reaches family.
    await h.tripDb.prepare("INSERT INTO notify_prefs (user_id,kind,enabled,channel,updated_at) VALUES (?, 'approval', 1, 'auto', 'x')").bind(h.id("Mum")).run();
    for (const kind of ["approval", "question", "idea-resolved", "booking-deadline", "prep-overdue", "wrap-up", "family-request"] as const)
      expect((await h.inTrip(() => notify(h.env, msg({ to: [byEmail(MUM)], kind })))).skipped, kind).toEqual([{ to: MUM, reason: "not-allowed" }]);
    expect((await h.inTrip(() => notify(h.env, msg({ to: [byEmail(MUM)], kind: "journal-post", travelersOnly: true })))).skipped[0].reason).toBe("not-allowed");
    expect(pushes).toHaveLength(0);
    expect((await h.inTrip(async () => notify(h.env, msg({ to: await familyReaders(h.env), kind: "journal-post", title: "Blair posted", url: "/journal" })))).sent).toEqual([{ email: MUM, channel: "push" }]);
    expect((await readPush()).title).toBe("Blair posted");
  });

  it("skips people who aren't on the trip, and never throws", async () => {
    expect((await h.inTrip(() => notify(h.env, msg({ to: [byName("Nobody"), byEmail("stranger@example.com")] })))).skipped.map((s) => s.reason)).toEqual(["unknown", "unknown"]);
    await optIn("blair@example.com");
    h.failD1(/FROM notify_prefs/);
    await expect(h.inTrip(() => notify(h.env, msg()))).resolves.toMatchObject({ skipped: [{ to: "Blair", reason: "failed" }] });
  });

  it("names the recipients", async () => {
    expect(await h.inTrip(() => travelersExceptId(h.id("Blair")))).toEqual([byId(h.id("Alex")), byId(h.id("Casey"))]);
    expect(await h.inTrip(() => travelerRecipients())).toEqual(["Alex", "Blair", "Casey"].map((n) => byId(h.id(n))));
    expect(await h.inTrip(() => familyReaders(h.env))).toEqual([byId(h.id("Mum"))]);
  });
});
