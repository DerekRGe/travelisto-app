/**
 * Owning the dev server a preview starts (roadmap O.1, O.5): from the moment the child exists, a signal or a failed start stops it, and the
 * stop is waited for, so a command that starts a preview never exits leaving Vite running. Only the child this command spawned is ever signalled.
 */
import type { ChildProcess } from "node:child_process";

export class PreviewStopped extends Error {}

const gone = (child: ChildProcess): boolean => child.exitCode !== null || child.signalCode !== null;

/** SIGTERM the child and wait until it has exited; SIGKILL it when it has not after `graceMs`. Resolves at once for a child that is already gone. */
const stopping = new WeakMap<ChildProcess, Promise<void>>();
export function stopChild(child: ChildProcess, graceMs = 5000): Promise<void> {
  if (gone(child)) return Promise.resolve();
  const already = stopping.get(child);
  if (already) return already; // a second caller waits for the same stop: one SIGTERM only
  const done = new Promise<void>((resolve) => {
    const timer = setTimeout(() => child.kill("SIGKILL"), graceMs);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill("SIGTERM");
  });
  stopping.set(child, done);
  return done;
}

/**
 * Runs `work` (the health wait and the seeding, which need the child up) with the child owned: an abort of `signal` at any moment, including
 * before `work` has begun, stops the child; `work` failing stops it too. In both cases the child has exited before this rejects.
 * Success leaves the child running for the caller (an abort of `signal` later still stops it).
 */
export async function superviseChild<T>(child: ChildProcess, signal: AbortSignal | undefined, work: (signal: AbortSignal | undefined) => Promise<T>): Promise<T> {
  let onAbort = () => {};
  // An abort ends the wait at once, even for work that does not look at the signal: the child is stopped first, then this rejects.
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => void stopChild(child).then(() => reject(new PreviewStopped("The preview was stopped before it finished starting.")));
  });
  aborted.catch(() => undefined); // never an unhandled rejection when the work finishes first
  if (signal?.aborted) onAbort();
  else signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const result = await Promise.race([work(signal), aborted]);
    if (signal?.aborted) throw new PreviewStopped("The preview was stopped before it finished starting.");
    return result;
  } catch (e) {
    signal?.removeEventListener("abort", onAbort);
    await stopChild(child);
    throw e;
  }
}
