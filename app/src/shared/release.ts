/**
 * The release this code is (roadmap O.11, O.13): `version` in app/package.json, `MAJOR.MINOR.PATCH`. A release tag (`v1.2.0`) names the
 * same number. It is not the build id (`__APP_VERSION__`, the commit a build was made from), which every deploy changes.
 * The app and the Worker both read it from here; a named import of a JSON file keeps only that one value in the bundle.
 */
import { version } from "../../package.json";

export const RELEASE_VERSION: string = version;

/** A release's `MAJOR.MINOR`, from `1.2`, `1.2.0` or `1.2.0-rc.1`; null when it is not one. */
export function releaseOf(v: string): { major: number; minor: number } | null {
  const m = /^(\d+)\.(\d+)(?:\.\d+(?:[-+][0-9A-Za-z.-]+)?)?$/.exec(v.trim());
  return m ? { major: Number(m[1]), minor: Number(m[2]) } : null;
}

/** Negative when `a` is an earlier release than `b`, 0 for the same `MAJOR.MINOR`, positive when later. */
export const compareReleases = (a: { major: number; minor: number }, b: { major: number; minor: number }): number => a.major - b.major || a.minor - b.minor;
