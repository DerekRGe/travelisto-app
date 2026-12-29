/**
 * Push notifications on this device: can it receive them, has the person allowed them, and subscribing or
 * unsubscribing it with the worker (worker/notify-routes.ts). The browser is only asked for permission when
 * the person turns notifications on, never on load.
 */
import type { NotifyKind, NotifyKindPref, NotifyState } from "@/shared/notify";
import { api, request } from "./people-api";
import { readIdentity, sameEmail } from "./people-session";
import { tripSettings } from "@/shared/trip-settings";

/**
 * - `supported`: push works here.
 * - `needs-install`: an iPhone or iPad in the browser. Safari only allows push for an app added to the Home Screen.
 * - `unsupported`: this browser has no Web Push.
 */
export type PushSupport = "supported" | "needs-install" | "unsupported";

export function isIos(nav: Pick<Navigator, "userAgent" | "maxTouchPoints"> = navigator): boolean {
  // iPadOS reports itself as a Mac; a touch screen gives it away.
  return /iPhone|iPad|iPod/.test(nav.userAgent) || (/Macintosh/.test(nav.userAgent) && nav.maxTouchPoints > 1);
}

export function isStandalone(): boolean {
  const legacy = (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return legacy || (typeof matchMedia === "function" && matchMedia("(display-mode: standalone)").matches);
}

export function pushSupport(): PushSupport {
  if (typeof window === "undefined" || typeof navigator === "undefined") return "unsupported";
  if (isIos() && !isStandalone()) return "needs-install";
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return "unsupported";
  return "supported";
}

/** "default" (not asked yet), "granted" or "denied" (blocked in the browser's settings). */
export function permission(): NotificationPermission {
  return typeof Notification === "undefined" ? "denied" : Notification.permission;
}

export function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const b64 = base64url.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64 + "===".slice((b64.length + 3) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** The browser's IANA time zone (for quiet hours), if it knows. */
const timeZone = (): string | undefined => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
};

/** A short name for this device in the person's list: "iPhone", "Android · Chrome", "Mac · Safari". */
export function deviceLabel(ua = navigator.userAgent, touch = navigator.maxTouchPoints): string {
  const os = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) || (/Macintosh/.test(ua) && touch > 1) ? "iPad" : /Android/.test(ua) ? "Android" : /Macintosh/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "";
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "";
  if (os === "iPhone" || os === "iPad") return os;
  return [os, browser].filter(Boolean).join(" · ") || "Browser";
}

async function registration(): Promise<ServiceWorkerRegistration> {
  return navigator.serviceWorker.ready;
}

/** This device's current push subscription, if any. */
export async function currentSubscription(): Promise<PushSubscription | null> {
  if (pushSupport() !== "supported") return null;
  return (await registration()).pushManager.getSubscription();
}

const sameKey = (sub: PushSubscription, key: Uint8Array) => {
  const have = sub.options?.applicationServerKey;
  if (!have) return true;
  const a = new Uint8Array(have);
  return a.length === key.length && a.every((b, i) => b === key[i]);
};

/**
 * Ask for permission (only ever from a tap), subscribe this device and tell the worker.
 * Returns the permission the browser ended on; "granted" means the device is subscribed.
 */
export async function subscribeDevice(publicKey: string): Promise<NotificationPermission> {
  const result = permission() === "granted" ? "granted" : await Notification.requestPermission();
  if (result !== "granted") return result;
  const reg = await registration();
  const key = keyBytes(publicKey);
  let sub = await reg.pushManager.getSubscription();
  // A subscription made with an older server key can't receive anything now: replace it.
  if (sub && !sameKey(sub, key)) {
    await sub.unsubscribe().catch(() => false);
    sub = null;
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  const json = sub.toJSON();
  await api("PUT", "/api/notify/subscription", { endpoint: sub.endpoint, keys: { p256dh: json.keys?.p256dh, auth: json.keys?.auth }, label: deviceLabel(), tz: timeZone() });
  rememberPushOwner(readIdentity()?.me.email);
  return "granted";
}

/** Whose notifications this device's subscription carries (R3): kept until the browser has really unsubscribed. */
export const pushOwnerKey = () => `${tripSettings().storagePrefix}:push-owner`;
function rememberPushOwner(email: string | undefined | null) {
  try {
    if (email) localStorage.setItem(pushOwnerKey(), email.toLowerCase());
    else localStorage.removeItem(pushOwnerKey());
  } catch {
    /* storage blocked: sign-out still unsubscribes */
  }
}
const pushOwner = () => {
  try {
    return localStorage.getItem(pushOwnerKey());
  } catch {
    return null;
  }
};
const within = <T,>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<undefined>((done) => setTimeout(() => done(undefined), ms))]);

/**
 * Sign-out or another account on this phone (R3): stop this device getting the previous person's notifications.
 * Best effort and bounded (`timeoutMs`): the browser forgets the subscription (works offline; the push service then
 * refuses the old endpoint and the worker prunes it), and the worker is told when it can be reached. Never throws.
 */
export async function forgetDevicePush(timeoutMs = 1_500): Promise<void> {
  try {
    if (pushSupport() !== "supported") return;
    const reg = await within(navigator.serviceWorker.getRegistration(), timeoutMs);
    const sub = reg ? await within(reg.pushManager.getSubscription(), timeoutMs) : null;
    if (!sub) {
      rememberPushOwner(null);
      return;
    }
    const server = request("DELETE", "/api/notify/subscription", { json: { endpoint: sub.endpoint }, timeoutMs }).catch(() => undefined);
    const browser = sub.unsubscribe().catch(() => false);
    const [, gone] = await within(Promise.all([server, browser]), timeoutMs) ?? [undefined, false];
    if (gone) rememberPushOwner(null);
  } catch {
    /* never in the way of signing out */
  }
}

/** The signed-in account is `email`: a subscription made for someone else is dropped (not awaited by callers). */
export function checkPushOwner(email: string | null | undefined): Promise<void> {
  const owner = pushOwner();
  if (!owner || !email || sameEmail(owner, email)) return Promise.resolve();
  return forgetDevicePush();
}

/** Stop this device getting pushes: the worker forgets it, then the browser does. */
export async function unsubscribeDevice(): Promise<void> {
  const sub = await currentSubscription();
  if (!sub) return;
  await api("DELETE", "/api/notify/subscription", { endpoint: sub.endpoint }).catch(() => undefined);
  if (await sub.unsubscribe().catch(() => false)) rememberPushOwner(null);
}

export const loadNotify = () => api<NotifyState>("GET", "/api/notify");
export const saveNotifyPrefs = (prefs: { enabled?: boolean; kinds?: Partial<Record<NotifyKind, NotifyKindPref>> }) => api<NotifyState["prefs"]>("PUT", "/api/notify/prefs", prefs);
/** Remember "Not now" on the offer for this person, on every device. */
export const saveNotifyPromptDismissals = (dismissals: number) => api<{ prompt_dismissals: number }>("PUT", "/api/notify/prompt", { dismissals });
export const sendTestNotification = () => api<{ sent: "push" | "email" | null }>("POST", "/api/notify/test");
