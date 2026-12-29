import { useSyncExternalStore } from "react";
import { toast } from "./toast";
import { t } from "@/i18n";

/**
 * A tiny cached async resource: loads once, shares the promise, notifies
 * subscribers. Used for content.json and pages.json.
 *
 * If a reload fails after a successful load, the last good data is kept
 * (status stays "ready", `stale: true`, `error` set) and a toast says so,
 * rather than swapping the page to an error state.
 */
export type ResourceState<T> =
  | { status: "idle"; data?: undefined; error?: undefined }
  | { status: "loading"; data?: undefined; error?: undefined }
  | { status: "ready"; data: T; error?: Error; /** true when a reload failed and `data` is the last good copy */ stale?: boolean }
  | { status: "error"; data?: undefined; error: Error };

export function createResource<T>(loader: () => Promise<T>) {
  let state: ResourceState<T> = { status: "idle" };
  let promise: Promise<T> | null = null;
  // Forced reloads are allowed to overlap. Only the newest request may publish
  // its result; otherwise a slow, older response can replace fresher data.
  let generation = 0;
  const subs = new Set<() => void>();
  const set = (s: ResourceState<T>) => {
    state = s;
    subs.forEach((f) => f());
  };
  const load = (force = false): Promise<T> => {
    if (promise && !force) return promise;
    if (state.status !== "ready") set({ status: "loading" });
    const requestGeneration = ++generation;
    const request = loader().then(
      (data) => {
        if (requestGeneration === generation) set({ status: "ready", data });
        return data;
      },
      (error: unknown) => {
        const err = error instanceof Error ? error : new Error(String(error));
        if (requestGeneration === generation) {
          if (state.status === "ready") {
            // Keep showing what we had; just flag it and tell the reader.
            set({ status: "ready", data: state.data, error: err, stale: true });
            toast.error(t.shell.refreshFailed);
          } else set({ status: "error", error: err });
        }
        throw error;
      },
    );
    promise = request;
    // Keep a successful load cached; drop a failed one so the next call retries.
    request.catch(() => {
      if (promise === request) promise = null;
    });
    return request;
  };
  const subscribe = (f: () => void) => {
    subs.add(f);
    return () => subs.delete(f);
  };
  /** `autoload: false`: the caller decides when the first load starts (content.ts waits for the account to be confirmed). */
  function use(autoload = true): ResourceState<T> & { reload: () => void } {
    // biome-ignore lint/correctness/useHookAtTopLevel: `use` is this resource's hook, called as `resource.use()` from components.
    const s = useSyncExternalStore(subscribe, () => state);
    if (autoload && s.status === "idle") queueMicrotask(() => load().catch(() => {}));
    return { ...s, reload: () => void load(true).catch(() => {}) };
  }
  /** Forget everything (the account changed). A request still running can no longer publish. */
  const reset = () => {
    generation++;
    promise = null;
    set({ status: "idle" });
  };
  return { load, use, get: () => state, reset };
}

export async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  const type = res.headers.get("content-type") ?? "";
  if (!type.includes("json")) throw new Error(`${url}: expected JSON, got ${type || "unknown"}`);
  return (await res.json()) as T;
}
