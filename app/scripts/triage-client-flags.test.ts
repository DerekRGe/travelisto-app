/** The people-layer tool (scripts/triage-client.ts) asked for help, or given a flag it does not have, sends nothing: run as a run does, against a server that counts. */
import { execFile } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { unknownFlag, wantsHelp } from "./cli-flags";

let server: Server;
let requests = 0;
beforeAll(async () => {
  server = createServer((_q, r) => {
    requests++;
    r.setHeader("content-type", "application/json");
    r.end("{}");
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
});
afterAll(() => new Promise((done) => server.close(done)));

const run = (...argv: string[]) =>
  new Promise<{ code: number; text: string }>((done) => {
    const app = join(import.meta.dirname, "..");
    const env = { ...process.env, TRIP_API_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, TRIAGE_TOKEN: "test", TRIP_RUN_TOKEN: "test" };
    execFile(process.execPath, [join(app, "node_modules/tsx/dist/cli.mjs"), join(import.meta.dirname, "triage-client.ts"), ...argv], { cwd: app, env }, (e, out, err) => done({ code: e ? Number(e.code) : 0, text: out + err }));
  });

it("--help prints the usage, and a flag a command does not have is refused, with no request made", async () => {
  const [help, unknown] = await Promise.all([run("proposals-ack", "2026-12-05-01", "--help"), run("unlock", "run-1", "--fail")]);
  expect(help).toMatchObject({ code: 0, text: expect.stringMatching(/^usage: triage-client/) });
  expect(unknown).toMatchObject({ code: 2, text: expect.stringContaining("unlock has no --fail. Nothing was done.") });
  expect(requests).toBe(0);
  await run("unlock", "run-1", "--failed");
  expect(requests).toBe(1);
}, 30_000);

it("a flag's value is not taken for a flag, and one that is missing its value does not hide the next flag", () => {
  const flags = { value: ["file"], bare: ["remove"] };
  expect(unknownFlag(["a", "--file", "x.md", "--remove"], flags)).toBeUndefined();
  expect(unknownFlag(["--file", "--fiel", "x.md"], flags)).toBe("--fiel");
  expect([wantsHelp(["publish", "-h"]), wantsHelp(["publish", "--summary", "help"])]).toEqual([true, false]);
});
