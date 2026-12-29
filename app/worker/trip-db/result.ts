/**
 * Errors cross the Durable Object boundary as values, not as exceptions. A SQL error is normal flow (a UNIQUE
 * violation is how family.ts learns an email is taken); thrown across RPC it would also be reported by the
 * runtime as an uncaught exception in the object, once per expected failure. So every RPC method of
 * TripDatabase returns a `Result`, and the Worker-side handles unwrap it, throwing a plain `Error` with the
 * same message (what the app's `String(e)` checks read).
 */
export type Result<T> = { ok: true; value: T } | { ok: false; error: string };

export async function guard<T>(f: () => T | Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, value: await f() };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export function unwrap<T>(r: Result<T>): T {
  if (r.ok) return r.value;
  throw new Error(r.error);
}
