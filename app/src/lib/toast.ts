import { useSyncExternalStore } from "react";

/**
 * Fire-and-forget notifications, rendered by <Toaster/>:
 *   toast("Saved")
 *   toast.success("Ticked")
 *   toast.error("Couldn't save")
 *   toast({ message: "Ticked", tone: "success", action: { label: "Undo", onClick: untick } })
 * A toast waits while it's touched, hovered or focused (<Toaster/> calls pauseToast / resumeToast).
 */
export interface ToastAction {
  label: string;
  onClick: () => void;
}
export interface Toast {
  id: number;
  message: string;
  tone: "info" | "success" | "error";
  action?: ToastAction;
  /** A second action, shown before `action` ("Change time" next to Undo). */
  also?: ToastAction;
  about?: string;
}
export interface ToastOptions {
  message: string;
  tone?: Toast["tone"];
  action?: ToastAction;
  also?: ToastAction;
  /** What it is about ("stop:<key>"): a newer toast about the same thing takes this one's place, so two Undos never disagree. */
  about?: string;
  /** ms before it disappears (default 3.2s, 5s for errors, 6s with an action) */
  duration?: number;
}
let toasts: Toast[] = [];
let nextId = 1;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

/** Each toast's countdown: paused while it's touched, hovered or focused, so an Undo can't vanish under a finger. */
const timers = new Map<number, { left: number; started: number; handle: ReturnType<typeof setTimeout> | null }>();

function push(input: string | ToastOptions, tone: Toast["tone"] = "info", ms?: number): number {
  const o: ToastOptions = typeof input === "string" ? { message: input, tone } : input;
  const t: Toast = { id: nextId++, message: o.message, tone: o.tone ?? "info", action: o.action, ...(o.also ? { also: o.also } : {}), ...(o.about ? { about: o.about } : {}) };
  const duration = o.duration ?? ms ?? (t.also ? 8000 : t.action ? 6000 : t.tone === "error" ? 5000 : 3200);
  if (t.about) {
    for (const old of toasts) if (old.about === t.about) forgetTimer(old.id);
    toasts = toasts.filter((old) => old.about !== t.about);
  }
  for (const old of toasts.slice(0, -2)) forgetTimer(old.id);
  toasts = [...toasts.slice(-2), t];
  emit();
  timers.set(t.id, { left: duration, started: Date.now(), handle: setTimeout(() => dismissToast(t.id), duration) });
  return t.id;
}
function forgetTimer(id: number) {
  const timer = timers.get(id);
  if (timer?.handle) clearTimeout(timer.handle);
  timers.delete(id);
}
/** Stop a toast's countdown (pointer over it, a finger on it, or focus inside it). */
export function pauseToast(id: number) {
  const timer = timers.get(id);
  if (!timer?.handle) return;
  clearTimeout(timer.handle);
  timer.handle = null;
  timer.left = Math.max(0, timer.left - (Date.now() - timer.started));
}
/** Carry on counting down, with at least a moment left to read it. */
export function resumeToast(id: number) {
  const timer = timers.get(id);
  if (!timer || timer.handle) return;
  timer.left = Math.max(timer.left, 1500);
  timer.started = Date.now();
  timer.handle = setTimeout(() => dismissToast(id), timer.left);
}
export function dismissToast(id: number) {
  forgetTimer(id);
  if (!toasts.some((t) => t.id === id)) return;
  toasts = toasts.filter((t) => t.id !== id);
  emit();
}
export const toast = Object.assign((input: string | ToastOptions) => push(input), {
  success: (m: string, action?: ToastAction) => push({ message: m, tone: "success", action }),
  error: (m: string, action?: ToastAction) => push({ message: m, tone: "error", action }),
});
export function useToasts() {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => toasts,
  );
}
