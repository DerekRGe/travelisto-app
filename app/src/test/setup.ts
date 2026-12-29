import "./install-trip-settings";
import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach } from "vitest";
import { setRoster } from "@/lib/roster";
import { setLogSink, setLogStrict } from "@/shared/log-core";
import { SEED_PEOPLE } from "./seed-people";
import { installFixtureSettings } from "./trip-settings";

// Who is on the trip is the server's roster, not a setting (src/lib/roster.ts): every test starts with the sample travelers on it (Alex,
// Blair, Casey, with the ids the seeded accounts have). A test about another roster calls setRoster().
beforeEach(() => {
  setRoster(SEED_PEOPLE.filter((p) => p.role === "owner" || p.role === "traveler").map((p) => ({ id: p.id, name: p.name })));
});

// The logging contract (docs/logging.md): a field the registry doesn't allow, or a value that looks like an email,
// a token or free text, throws in tests. Lines go nowhere unless a test captures them (setLogSink).
setLogStrict(true);
// LOG_TEST_PRINT=1 npx vitest … prints them.
const printLines = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.LOG_TEST_PRINT;
setLogSink(printLines ? (line) => void (globalThis as unknown as { process: { stderr: { write(s: string): void } } }).process.stderr.write(`${JSON.stringify(line)}\n`) : () => {});

// The trip's settings are data (src/shared/trip-settings.ts): every test file, and every test in it, starts with the
// plan folder's own. A test that needs others installs them (src/test/trip-settings.ts).
afterEach(() => {
  cleanup();
  installFixtureSettings();
});
