import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cacheName } from "./ci-install";

const controller = join(import.meta.dirname, "ci-local.ts");
const scratch: string[] = [];

afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "ci-controller-test-"));
  scratch.push(dir);
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const stateHome = join(dir, "state");
  const state = join(stateHome, "trip-engine-ci");
  mkdirSync(state, { recursive: true });
  const calls = join(dir, "calls");
  const lane = join(dir, "lane");
  const env = { PATH: `${bin}${delimiter}${process.env.PATH}`, CI_LOCAL_RETRY_MS: "50", TMPDIR: dir, XDG_STATE_HOME: stateHome, HEAVY_LANE_DIR: lane, MOCK_CI: dir };

  function mock(name: string, body: string): void {
    writeFileSync(join(bin, name), `#!/bin/bash
set -euo pipefail
printf '%s %s\n' '${name}' "$*" >> "$MOCK_CI/calls"
${body}
`, { mode: 0o700 });
  }

  mock("git", 'case "$1" in remote) echo https://github.com/example/private.git ;; bundle) touch "$3" ;; esac');
  mock("gh", "exit 97");
  mock("limactl", "exit 97");
  mock("caffeinate", "exit 0");

  function launch(...args: string[]): { child: ChildProcess; result: Promise<{ code: number | null; output: string }> } {
    const child = spawn(process.execPath, ["--import", "tsx", controller, ...args], { env });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => { output += chunk; });
    child.stderr.on("data", (chunk: Buffer) => { output += chunk; });
    return {
      child,
      result: new Promise((resolve, reject) => {
        child.on("error", reject);
        child.on("close", (code) => resolve({ code, output }));
      }),
    };
  }

  return { dir, state, calls, lane, mock, launch, commands: () => existsSync(calls) ? readFileSync(calls, "utf8") : "" };
}

describe("CI runner controller", () => {
  it("rejects an invalid mode before contacting GitHub", async () => {
    const f = fixture();
    const result = await f.launch("mode", "verify", "external").result;
    expect(result.code).toBe(1);
    expect(result.output).toContain("hosted|local");
    expect(f.commands()).toBe("");
  });

  it("keeps routing unchanged when the listener is absent", async () => {
    const f = fixture();
    const result = await f.launch("mode", "verify", "local").result;
    expect(result.code).toBe(1);
    expect(result.output).toContain("not listening");
    expect(f.commands()).not.toContain("gh ");
  });

  it("keeps routing unchanged when GitHub sees the runner as offline", async () => {
    const f = fixture();
    mkdirSync(join(f.state, "verify.lock"));
    writeFileSync(join(f.state, "verify.lock", "owner.json"), JSON.stringify({ pid: process.pid, token: "test" }));
    writeFileSync(join(f.state, "verify.json"), JSON.stringify({
      repo: "example/private", vm: "test-vm", runner: "test-runner", phase: "listening",
    }));
    f.mock("gh", `case "$2" in
      repos/example/private) echo true ;;
      --paginate) echo '[{"runners":[{"name":"test-runner","status":"offline","busy":false,"labels":[{"name":"trip-ci-verify"}]}]}]' ;;
      *) exit 97 ;;
    esac`);
    const result = await f.launch("mode", "verify", "local").result;
    expect(result.code).toBe(1);
    expect(result.output).toContain("does not have a ready");
    expect(f.commands()).toContain("gh api --paginate");
    expect(f.commands()).not.toMatch(/variable set|limactl /);
  });

  it("rejects a stale controller record even if its pid is alive", async () => {
    const f = fixture();
    mkdirSync(join(f.state, "verify.lock"));
    writeFileSync(join(f.state, "verify.lock", "owner.json"), JSON.stringify({ pid: process.pid, pidStart: "previous process", token: "test" }));
    writeFileSync(join(f.state, "verify.json"), JSON.stringify({
      repo: "example/private", vm: "test-vm", runner: "test-runner", phase: "listening",
    }));
    const result = await f.launch("mode", "verify", "local").result;
    expect(result.code).toBe(1);
    expect(result.output).toContain("not listening");
    expect(f.commands()).not.toContain("gh ");
  });

  it("changes only the selected lane when returning to hosted", async () => {
    const f = fixture();
    f.mock("gh", "exit 0");
    const result = await f.launch("mode", "deploy", "hosted").result;
    expect(result.code).toBe(0);
    expect(f.commands()).toContain("gh variable set DEPLOY_RUNNER_MODE --body hosted --repo example/private");
    expect(f.commands()).not.toContain("CI_RUNNER_MODE");
  });

  it("stops a cancelled Docker check before freeing the host heavy lane", async () => {
    const f = fixture();
    f.mock("docker", `case "$1" in
      build) cat >/dev/null ;;
      start) touch "$MOCK_CI/running" ;;
      inspect)
        if [[ -f "$MOCK_CI/running" ]]; then echo '{"Running":true,"ExitCode":0}'; else echo '{"Running":false,"ExitCode":143}'; fi ;;
      stop) rm "$MOCK_CI/running" ;;
      rm) test -d "$HEAVY_LANE_DIR" && touch "$MOCK_CI/cleaned-while-locked" ;;
    esac`);
    const { child, result } = f.launch("verify");
    try {
      await expect.poll(() => existsSync(join(f.dir, "running")), { timeout: 4000 }).toBe(true);
      child.kill("SIGTERM");
      expect((await result).code).toBe(130);
      expect(f.commands()).toContain("docker build --target verify --tag trip-engine-ci:local -");
      expect(f.commands()).toMatch(/docker stop --time 15 trip-ci-check-[^\n]+\n[\s\S]*docker rm -f trip-ci-check-/);
      expect(existsSync(join(f.dir, "cleaned-while-locked"))).toBe(true);
      expect(existsSync(f.lane)).toBe(false);
    } finally {
      if (child.exitCode === null) child.kill("SIGTERM");
      await result;
    }
  }, 10_000);

  it("drains a leased deploy runner on SIGTERM and removes it after its job finishes", async () => {
    const f = fixture();
    f.mock("gh", `case "$2" in
      repos/example/private) echo true ;;
      --method) echo registration-token-fixture ;;
      --paginate) echo '[{"runners":[]}]' ;;
      *) exit 97 ;;
    esac`);
    f.mock("limactl", `case "$1" in
      start) echo "$4" > "$MOCK_CI/vm" ;;
      list) cat "$MOCK_CI/vm" ;;
      delete) touch "$MOCK_CI/vm-deleted" ;;
      shell)
        shift 5
        case "$1" in
          build) cat >/dev/null ;;
          volume)
            if [[ "$2" == inspect ]]; then echo "/var/lib/docker/volumes/$5/_data"; fi ;;
          start) if [[ "$2" != --attach ]]; then touch "$MOCK_CI/assigned"; fi ;;
          exec)
            if [[ "$2" == -i ]]; then
              grep -qx registration-token-fixture
            elif [[ "$3" == touch ]]; then
              test -d "$HEAVY_LANE_DIR" && touch "$MOCK_CI/granted"
            else
              test -e "$MOCK_CI/assigned"
            fi ;;
          inspect)
            if [[ -f "$MOCK_CI/finished" ]]; then echo '{"Running":false,"ExitCode":0}'; else echo '{"Running":true,"ExitCode":0}'; fi ;;
          ps) if [[ -f "$MOCK_CI/assigned" ]]; then echo 'job-container'; fi ;;
          rm) touch "$MOCK_CI/runner-cleaned" ;;
        esac ;;
    esac`);
    const { child, result } = f.launch("start", "deploy");
    try {
      await expect.poll(() => existsSync(join(f.dir, "granted")), { timeout: 5000 }).toBe(true);
      child.kill("SIGTERM");
      await expect.poll(() => readFileSync(join(f.state, "deploy.json"), "utf8"), { timeout: 5000 }).toContain("draining");
      expect(existsSync(f.lane)).toBe(true);
      expect(existsSync(join(f.dir, "runner-cleaned"))).toBe(false);
      expect(existsSync(join(f.dir, "vm-deleted"))).toBe(false);
      writeFileSync(join(f.dir, "finished"), "");
      expect((await result).code).toBe(0);
      expect(existsSync(join(f.dir, "runner-cleaned"))).toBe(true);
      expect(existsSync(join(f.dir, "vm-deleted"))).toBe(true);
      expect(existsSync(f.lane)).toBe(false);
      expect(f.commands()).not.toContain("registration-token-fixture");
    } finally {
      writeFileSync(join(f.dir, "finished"), "");
      if (child.exitCode === null) child.kill("SIGTERM");
      await result;
    }
  }, 15_000);

  it("starts a new runner in a new VM when GitHub fails, instead of exiting, and keeps the Mac awake", async () => {
    const f = fixture();
    // The first registration token request fails, as it does when the network is not back after a sleep.
    f.mock("gh", `case "$2" in
      repos/example/private) echo true ;;
      --method)
        if [[ "$3" == POST && ! -f "$MOCK_CI/failed-once" ]]; then touch "$MOCK_CI/failed-once"; exit 1; fi
        echo registration-token-fixture ;;
      --paginate) echo '[{"runners":[]}]' ;;
      *) exit 97 ;;
    esac`);
    f.mock("limactl", `case "$1" in
      start)
        echo "$4" > "$MOCK_CI/vm"; echo "$4" >> "$MOCK_CI/vms"
        # The first replacement VM fails to start too (its image pull, say): one more try, not an exit.
        if [[ $(wc -l < "$MOCK_CI/vms") -eq 2 ]]; then exit 1; fi ;;
      list) cat "$MOCK_CI/vm" ;;
      delete) echo "$3" >> "$MOCK_CI/vms-deleted" ;;
      shell)
        shift 5
        case "$1" in
          build) cat >/dev/null ;;
          volume)
            if [[ "$2" == inspect ]]; then echo "/var/lib/docker/volumes/$5/_data"; fi ;;
          exec)
            if [[ "$2" == -i ]]; then grep -qx registration-token-fixture; else exit 1; fi ;;
          inspect) echo '{"Running":true,"ExitCode":0}' ;;
        esac ;;
    esac`);
    const { child, result } = f.launch("start", "verify");
    const vms = () => (existsSync(join(f.dir, "vms")) ? readFileSync(join(f.dir, "vms"), "utf8").trim().split("\n") : []);
    const session = () => (existsSync(join(f.state, "verify.json")) ? readFileSync(join(f.state, "verify.json"), "utf8") : "");
    try {
      await expect.poll(() => vms().length === 3 && session().includes("listening"), { timeout: 10_000 }).toBe(true);
      const [first, second, third] = vms();
      expect(new Set([first, second, third]).size).toBe(3);
      expect(session()).toContain(third);
      expect(readFileSync(join(f.dir, "vms-deleted"), "utf8").trim().split("\n")).toEqual([first, second]);
      expect(f.commands()).toMatch(process.platform === "darwin" ? /caffeinate -i -w \d+/ : /^/);
      child.kill("SIGTERM");
      const done = await result;
      expect(done.code).toBe(0);
      expect(done.output).toContain("Waiting for GitHub, then starting a new runner in a new VM.");
      expect(readFileSync(join(f.dir, "vms-deleted"), "utf8").trim().split("\n")).toEqual([first, second, third]);
    } finally {
      if (child.exitCode === null) child.kill("SIGTERM");
      await result;
    }
  }, 15_000);
  /** T.12: `start verify` with a GitHub that serves main's two files and a VM whose jobs end at once, so the loop comes round again. */
  function cacheFixture(o: { github?: boolean } = {}) {
    const f = fixture();
    const lockText = '{"lockfileVersion":3,"packages":{"":{}}}\n';
    const pkgText = '{"name":"x","scripts":{"postinstall":"node evil.js"},"dependencies":{}}\n';
    const name = cacheName(lockText, pkgText);
    writeFileSync(join(f.dir, "lock"), lockText);
    writeFileSync(join(f.dir, "pkg"), pkgText);
    writeFileSync(join(f.dir, "sum"), "aaa");
    writeFileSync(join(f.dir, "held"), name);
    f.mock("gh", `case "$2" in
      repos/example/private) echo true ;;
      -H) ${o.github === false ? "exit 1" : 'case "$4" in *package-lock.json*) cat "$MOCK_CI/lock" ;; *) cat "$MOCK_CI/pkg" ;; esac'} ;;
      --method) echo registration-token-fixture ;;
      --paginate) echo '[{"runners":[]}]' ;;
      *) exit 97 ;;
    esac`);
    f.mock("limactl", `case "$1" in
      start) echo "$4" >> "$MOCK_CI/vms" ;;
      list) echo none ;;
      shell)
        shift 4
        case "$1" in
          find) if [[ -f "$MOCK_CI/cannot-clear" ]]; then exit 1; fi ;;
          sha256sum) echo "$(cat "$MOCK_CI/sum")  $2" ;;
          ls) cat "$MOCK_CI/held" ;;
          docker)
            case "$2" in
              build) cat >/dev/null ;;
              run) cat > "$MOCK_CI/builder-in.tar"; echo built >> "$MOCK_CI/builds" ;;
              volume) if [[ "$3" == inspect ]]; then echo "/var/lib/docker/volumes/$6/_data"; fi ;;
              exec) if [[ "$3" == -i ]]; then cat >/dev/null; else exit 1; fi ;;
              inspect) echo registered >> "$MOCK_CI/jobs"; echo '{"Running":false,"ExitCode":0}' ;;
            esac ;;
        esac ;;
    esac`);
    const lines = (name: string) => (existsSync(join(f.dir, name)) ? readFileSync(join(f.dir, name), "utf8").trim().split("\n").length : 0);
    return { ...f, name, vms: () => lines("vms"), builds: () => lines("builds"), jobs: () => lines("jobs") };
  }

  it("makes the package cache once from main's files, mounts it read-only into each runner, and makes it again only when it is not as it was left (T.12)", async () => {
    const f = cacheFixture();
    const { child, result } = f.launch("start", "verify");
    try {
      // Several jobs on one lockfile: one build.
      await expect.poll(() => f.jobs() >= 3, { timeout: 15_000 }).toBe(true);
      expect(f.builds()).toBe(1);
      const calls = f.commands();
      // The builder writes to the folder; every runner container gets the same folder read-only.
      expect(calls).toContain(`docker run --rm -i --mount type=bind,source=/var/cache/trip-ci/npm,target=/out trip-engine-ci:local bash -euc`);
      expect(calls).toContain(`/out/${f.name}`);
      const creates = calls.split("\n").filter((line) => line.includes("docker create"));
      expect(creates.length).toBeGreaterThan(1);
      for (const line of creates) expect(line).toContain("--mount type=bind,source=/var/cache/trip-ci/npm,target=/opt/trip-ci-npm,readonly");
      expect(calls).not.toMatch(/target=\/opt\/trip-ci-npm(?!,readonly)/);
      // The builder is given main's lockfile as it is, and package.json without the package's own scripts.
      const sent = (name: string) => spawnSync("tar", ["-xOf", join(f.dir, "builder-in.tar"), name], { encoding: "utf8" }).stdout;
      expect(sent("package-lock.json")).toBe(readFileSync(join(f.dir, "lock"), "utf8"));
      expect(JSON.parse(sent("package.json"))).toEqual({ name: "x", dependencies: {} });
      // A job changed the tar: its hash is no longer the one recorded on this side.
      writeFileSync(join(f.dir, "sum"), "bbb");
      await expect.poll(() => f.builds(), { timeout: 15_000 }).toBe(2);
      // A job left a second file beside it.
      const before = f.jobs();
      await expect.poll(() => f.jobs() > before + 1, { timeout: 15_000 }).toBe(true);
      expect(f.builds()).toBe(2);
      writeFileSync(join(f.dir, "held"), `${f.name}\nother.tar`);
      // The mock never takes the second file away, so the controller makes the cache again on every pass until the
      // test does. How many passes that is depends on the machine (on a fast one, several between two looks), so the
      // count is not pinned: it grows while the file is there, and stops once it is gone.
      await expect.poll(() => f.builds() > 2, { timeout: 15_000 }).toBe(true);
      writeFileSync(join(f.dir, "held"), f.name);
      const settling = f.jobs();
      await expect.poll(() => f.jobs() > settling + 2, { timeout: 15_000 }).toBe(true); // a pass that began before the file went may still build
      const settled = { builds: f.builds(), jobs: f.jobs() };
      await expect.poll(() => f.jobs() > settled.jobs + 2, { timeout: 15_000 }).toBe(true);
      expect(f.builds()).toBe(settled.builds);
      child.kill("SIGTERM");
      const done = await result;
      expect(done.code).toBe(0);
      expect(done.output).toContain("The package cache is not as the controller left it: making it again.");
    } finally {
      if (child.exitCode === null) child.kill("SIGTERM");
      await result;
    }
  }, 60_000);

  it("serves jobs without a cache when main's files cannot be read: they install in full (T.12)", async () => {
    const f = cacheFixture({ github: false });
    const { child, result } = f.launch("start", "verify");
    try {
      await expect.poll(() => f.jobs() >= 2, { timeout: 15_000 }).toBe(true);
      expect(f.builds()).toBe(0);
      child.kill("SIGTERM");
      const done = await result;
      expect(done.code).toBe(0);
      expect(done.output).toContain("The package cache was not made");
      expect(done.output).toContain("jobs install in full.");
    } finally {
      if (child.exitCode === null) child.kill("SIGTERM");
      await result;
    }
  }, 30_000);
  it("a changed cache that cannot be cleared is never given to a job: the VM is discarded and a new one serves (T.12)", async () => {
    const f = cacheFixture();
    const { child, result } = f.launch("start", "verify");
    try {
      await expect.poll(() => f.jobs() >= 2, { timeout: 15_000 }).toBe(true);
      expect(f.vms()).toBe(1);
      // A job changed the tar, and the folder then refuses to be emptied.
      writeFileSync(join(f.dir, "cannot-clear"), "");
      writeFileSync(join(f.dir, "sum"), "bbb");
      await expect.poll(() => f.vms(), { timeout: 15_000 }).toBeGreaterThan(1);
      // From the change until the folder can be cleared again, no runner is created.
      // (Each new VM's probe is a container too; it takes no job.)
      const creates = () => f.commands().split("\n").filter((line) => line.includes("docker create") && !line.includes("--name trip-ci-probe")).length;
      const before = creates();
      await expect.poll(() => f.vms(), { timeout: 15_000 }).toBeGreaterThan(2);
      expect(creates()).toBe(before);
      rmSync(join(f.dir, "cannot-clear"));
      await expect.poll(() => creates(), { timeout: 15_000 }).toBeGreaterThan(before);
      child.kill("SIGTERM");
      const done = await result;
      expect(done.output).toContain("Waiting for GitHub, then starting a new runner in a new VM.");
    } finally {
      if (child.exitCode === null) child.kill("SIGTERM");
      await result;
    }
  }, 60_000);
});

describe("a public repository (O.18: replaces \"the repository is still private\")", () => {
  /** A controller that is listening for `repo`, so `mode verify local` reaches the safety check. */
  function listening(repo: string, policy: string) {
    const f = fixture();
    f.mock("git", `case "$1" in remote) echo https://github.com/${repo}.git ;; esac`);
    mkdirSync(join(f.state, "verify.lock"));
    writeFileSync(join(f.state, "verify.lock", "owner.json"), JSON.stringify({ pid: process.pid, token: "test" }));
    writeFileSync(join(f.state, "verify.json"), JSON.stringify({ repo, vm: "test-vm", runner: "test-runner", phase: "listening" }));
    f.mock("gh", `case "$2" in
      repos/${repo}) echo false ;;
      repos/${repo}/actions/permissions/fork-pr-contributor-approval) ${policy} ;;
      --paginate) echo '[{"runners":[{"name":"test-runner","status":"offline","busy":false,"labels":[{"name":"trip-ci-verify"}]}]}]' ;;
      *) exit 97 ;;
    esac`);
    return f;
  }

  it("serves only when GitHub holds every outside contributor's workflow run for approval", async () => {
    const f = listening("example/public", "echo all_external_contributors");
    const result = await f.launch("mode", "verify", "local").result;
    // Past the safety check: it went on to ask for the runner (which the fixture says is offline).
    expect(result.output).toContain("does not have a ready");
    expect(f.commands()).toContain("gh api repos/example/public/actions/permissions/fork-pr-contributor-approval");
    expect(f.commands()).toContain("gh api --paginate");
  });

  it.each([
    ["a weaker policy", "echo first_time_contributors", "'first_time_contributors'"],
    // A GitHub error is an error, never a yes.
    ["no answer from GitHub", "exit 1", "gh exited 1"],
  ])("refuses with %s, before touching the runner or the variable", async (_what, policy, said) => {
    const f = listening("example/public", policy);
    const result = await f.launch("mode", "verify", "local").result;
    expect(result.code).toBe(1);
    expect(result.output).toContain(said);
    if (said.startsWith("'")) expect(result.output).toContain("The repository is public");
    expect(f.commands()).not.toMatch(/--paginate|variable set|limactl /);
  });

  it("start refuses to make a VM for a public repository without the approval policy", async () => {
    const f = fixture();
    f.mock("git", 'case "$1" in remote) echo https://github.com/example/public.git ;; esac');
    f.mock("gh", `case "$2" in
      repos/example/public) echo false ;;
      repos/example/public/actions/permissions/fork-pr-contributor-approval) echo first_time_contributors_new_to_github ;;
      *) exit 97 ;;
    esac`);
    const result = await f.launch("start", "verify").result;
    expect(result.code).toBe(1);
    expect(result.output).toContain("The repository is public");
    expect(f.commands()).not.toContain("limactl");
  });
});

describe("the runner's job guard (ci/runner-guard.sh, O.18)", () => {
  const guard = join(import.meta.dirname, "..", "..", "ci", "runner-guard.sh");
  const REPO = "owner/trip-planner-app";
  /** Runs the guard as the job-start hook does, with GitHub's variables for one job and its event file. */
  function job(label: string, env: Record<string, string>, event?: object) {
    const dir = mkdtempSync(join(tmpdir(), "ci-guard-test-"));
    scratch.push(dir);
    const path = join(dir, "event.json");
    if (event) writeFileSync(path, JSON.stringify(event));
    const r = spawnSync("bash", [guard], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", RUNNER_REPO: REPO, RUNNER_LABEL: label, GITHUB_EVENT_PATH: path, ...env } });
    return { status: r.status, stderr: r.stderr };
  }
  const pr = (head: string | null) => job("trip-ci-verify", { GITHUB_EVENT_NAME: "pull_request" }, { pull_request: { head: { repo: head === null ? null : { full_name: head } } } });

  it("the verify runner takes this repository's own pull requests, a push, the nightly run and Run workflow", () => {
    expect(pr(REPO).status).toBe(0);
    // GitHub's names are not case-sensitive.
    expect(pr("Owner/Trip-Planner-App").status).toBe(0);
    for (const event of ["push", "schedule", "workflow_dispatch"]) expect(job("trip-ci-verify", { GITHUB_EVENT_NAME: event }).status, event).toBe(0);
  });

  it("refuses a fork's pull request, even when its workflow asked for this runner by its label", () => {
    for (const head of ["someone/trip-planner-app", "owner/trip-planner-app-fork", null]) {
      const r = pr(head);
      expect(r.status, `${head}`).toBe(1);
      expect(r.stderr).toContain("runs on GitHub's own runners, never on this Mac");
    }
    // An event file that cannot be read is a refusal, never a yes.
    expect(job("trip-ci-verify", { GITHUB_EVENT_NAME: "pull_request" }).status).toBe(1);
  });

  it("refuses every other event on the verify runner, and anything but main's Deploy job on the deployment runner", () => {
    for (const event of ["pull_request_target", "workflow_run", "issue_comment", ""]) expect(job("trip-ci-verify", { GITHUB_EVENT_NAME: event }).status, event).toBe(1);
    const deploy = { GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/heads/main", GITHUB_JOB: "deploy", GITHUB_WORKFLOW_REF: `${REPO}/.github/workflows/deploy.yml@refs/heads/main` };
    expect(job("trip-ci-deploy", deploy).status).toBe(0);
    for (const change of [{ GITHUB_EVENT_NAME: "pull_request" }, { GITHUB_REF: "refs/heads/feature" }, { GITHUB_JOB: "smoke" }, { GITHUB_WORKFLOW_REF: `${REPO}/.github/workflows/pull-request.yml@refs/heads/main` }]) {
      expect(job("trip-ci-deploy", { ...deploy, ...change }).status, JSON.stringify(change)).toBe(1);
    }
    expect(job("trip-ci-other", { GITHUB_EVENT_NAME: "push" }).status).toBe(1);
  });

  it("is built into the runner image as the job-start hook's guard", () => {
    const ci = (name: string) => readFileSync(join(import.meta.dirname, "..", "..", "ci", name), "utf8");
    const dockerfile = ci("Dockerfile");
    expect(dockerfile).toContain("COPY runner-guard.sh /usr/local/bin/trip-ci-job-guard");
    expect(dockerfile).toContain("COPY runner-hook.sh /usr/local/bin/trip-ci-job-start.sh");
    expect(dockerfile).toContain("ACTIONS_RUNNER_HOOK_JOB_STARTED=/usr/local/bin/trip-ci-job-start.sh");
    // The hook finds the worker with ps and pkill, which the image installs.
    expect(dockerfile).toMatch(/apt-get install -y --no-install-recommends [^\n]*\bprocps\b/);
    // Ephemeral: one job per runner, so a stopped job leaves no runner behind to take another.
    expect(ci("runner-entry.sh")).toMatch(/config\.sh [^\n]*--ephemeral/);
    expect(readFileSync(controller, "utf8")).toContain('"runner-guard.sh", "runner-hook.sh"');
  });
});

/**
 * The job-start hook (ci/runner-hook.sh) runs as the first step of the job, inside the runner's worker process. A hook
 * that only exits non-zero fails that step, and the runner still runs the job's `if: always()` and `if: failure()` steps.
 * These run the real hook and guard under a stand-in worker that does the same: the hook, then an always() step.
 */
describe("a refused job runs no step at all (ci/runner-hook.sh, O.18)", () => {
  const ciDir = join(import.meta.dirname, "..", "..", "ci");
  const REPO = "owner/trip-planner-app";
  function runJob(label: string, env: Record<string, string>, event: object = {}) {
    const dir = mkdtempSync(join(tmpdir(), "ci-hook-test-"));
    scratch.push(dir);
    mkdirSync(join(dir, "bin"));
    // The guard under the name the image gives it.
    writeFileSync(join(dir, "bin", "trip-ci-job-guard"), `#!/bin/sh\nexec bash "${join(ciDir, "runner-guard.sh")}" "$@"\n`, { mode: 0o755 });
    // The stand-in for the runner's Runner.Worker: the hook as a step, its result ignored as the runner ignores it for an
    // always() step, then that step.
    const worker = join(dir, "bin", "Runner.Worker");
    writeFileSync(worker, `#!/usr/bin/env bash\nbash "${join(ciDir, "runner-hook.sh")}"\necho "always() step ran" > "${dir}/always-step"\n`, { mode: 0o755 });
    writeFileSync(join(dir, "event.json"), JSON.stringify(event));
    const r = spawnSync("bash", [worker], {
      encoding: "utf8",
      timeout: 30_000,
      env: { PATH: `${join(dir, "bin")}${delimiter}${process.env.PATH ?? ""}`, RUNNER_REPO: REPO, RUNNER_LABEL: label, GITHUB_EVENT_PATH: join(dir, "event.json"), ...env },
    });
    return { signal: r.signal, status: r.status, stderr: r.stderr, stepRan: existsSync(join(dir, "always-step")) };
  }

  it("a fork's pull request on the verify runner: the hook kills the worker, and the always() step after it never runs", () => {
    const r = runJob("trip-ci-verify", { GITHUB_EVENT_NAME: "pull_request" }, { pull_request: { head: { repo: { full_name: "someone/trip-planner-app" } } } });
    expect(r.stderr).toContain("runs on GitHub's own runners, never on this Mac");
    expect(r.signal).toBe("SIGKILL");
    expect(r.stepRan).toBe(false);
  });

  it("anything but main's Deploy job on the deployment runner: the same", () => {
    const r = runJob("trip-ci-deploy", { GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/heads/feature", GITHUB_JOB: "deploy", GITHUB_WORKFLOW_REF: `${REPO}/.github/workflows/deploy.yml@refs/heads/feature` });
    expect(r.stderr).toContain("accepts only the production Deploy job from main");
    expect(r.signal).toBe("SIGKILL");
    expect(r.stepRan).toBe(false);
  });

  // An admitted job goes on to ask for the heavy lane under /run/trip-ci, which only the runner container has.
  it.skipIf(existsSync("/run/trip-ci"))("an admitted job keeps its worker: the hook never kills a job the guard lets through", () => {
    const r = runJob("trip-ci-verify", { GITHUB_EVENT_NAME: "pull_request" }, { pull_request: { head: { repo: { full_name: REPO } } } });
    expect(r.signal).toBeNull();
    expect(r.stepRan).toBe(true);
  });
});
