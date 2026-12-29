import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { CACHE_DIR, cacheName, withoutScripts } from "./ci-install";
import { alive, lanePath, type LockHandle, readOwner, release, startOf, tryAcquire } from "./heavy-lane";

const root = join(import.meta.dirname, "..", "..");
const buildContext = join(root, "ci");
const stateDir = join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "trip-engine-ci");
const image = "trip-engine-ci:local";
const roles = {
  verify: { variable: "CI_RUNNER_MODE", label: "trip-ci-verify" },
  deploy: { variable: "DEPLOY_RUNNER_MODE", label: "trip-ci-deploy" },
} as const;

type Role = keyof typeof roles;
type Mode = "hosted" | "local";
type Runner = { id: number; name: string; status: string; busy: boolean; labels: { name: string }[] };
/** `cache` is the package cache the controller last made in this VM: the tar's name (`lock`) and the tar's own hash (see ensureCache). */
type Session = { repo: string; vm: string; runner?: string; phase: "preparing" | "listening" | "working" | "draining"; cache?: { lock: string; tar: string } };
type Container = { Running: boolean; ExitCode: number; OOMKilled: boolean };
type RunOptions = { display?: boolean; input?: string | Buffer; allowFailure?: boolean };
/** `bytes` is the output exactly as written; `stdout` is the same as text, trimmed. */
type Run = (args: string[], options?: RunOptions) => Promise<{ stdout: string; code: number; bytes: Buffer }>;

const freshId = () => randomUUID().slice(0, 12);
const sessionPath = (role: Role) => join(stateDir, `${role}.json`);
const sessionLock = (role: Role) => join(stateDir, `${role}.lock`);
const stopPath = (role: Role) => join(stateDir, `${role}.stop`);
const appFile = (...parts: string[]) => join(root, "app", ...parts);

/** Detach children from the terminal's signal group. The controller drains or stops its own Docker resources. */
function run(program: string, args: string[], options: RunOptions = {}): ReturnType<Run> {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { cwd: root, detached: true, stdio: [options.input === undefined ? "ignore" : "pipe", "pipe", "pipe"] });
    const out: Buffer[] = [];
    let stderr = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      if (options.display) process.stdout.write(chunk);
      else out.push(chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (options.display) process.stderr.write(chunk);
      else stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (status) => {
      const code = status ?? 1;
      if (code && !options.allowFailure) reject(new Error(`${program} exited ${code}${stderr ? `\n${stderr.trim()}` : ""}`));
      else resolve({ stdout: Buffer.concat(out).toString().trim(), code, bytes: Buffer.concat(out) });
    });
    child.stdin?.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code !== "EPIPE") reject(error);
    });
    child.stdin?.end(options.input);
  });
}

const docker: Run = (args, options) => run("docker", args, options);
const gh: Run = (args, options) => run("gh", args, options);
const lima: Run = (args, options) => run("limactl", args, options);
const guest = (vm: string): Run => (args, options) => lima(["shell", "--workdir=/", vm, "sudo", ...args], options);
const guestDocker = (vm: string): Run => (args, options) => guest(vm)(["docker", ...args], options);
/** The package cache's folder in the VM. It is on the VM's own disk, not a Docker volume, so clearGuest leaves it. */
const guestCache = "/var/cache/trip-ci/npm";

async function repoName(): Promise<string> {
  const { stdout } = await run("git", ["remote", "get-url", "origin"]);
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(stdout);
  if (!match) throw new Error("The origin remote must point to a github.com repository.");
  return match[1];
}

function loadSession(role: Role): Session | undefined {
  const file = sessionPath(role);
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
}

function saveSession(role: Role, session: Session): void {
  const file = sessionPath(role);
  writeFileSync(`${file}.new`, JSON.stringify(session), { mode: 0o600 });
  renameSync(`${file}.new`, file);
}

function activeController(role: Role): boolean {
  const owner = readOwner(sessionLock(role));
  if (!owner || !alive(owner.pid)) return false;
  const started = startOf(owner.pid);
  return !owner.pidStart || !started || started === owner.pidStart;
}

/** GitHub's name for "Require approval for all outside collaborators" (.github/settings/actions.json). */
const ALL_OUTSIDE = "all_external_contributors";

/**
 * Why this Mac may not serve the repository's jobs now, or undefined when it may (roadmap O.18; until then, "the
 * repository is still private"). A private repository: only its collaborators open pull requests. A public one: GitHub
 * must hold every outside contributor's workflow run until a maintainer approves it, so a fork's pull request that edits
 * a workflow to ask for this runner is read before it can start. Even an approved one is refused by the runner's own
 * job guard (ci/runner-guard.sh), and the workflows send it to GitHub's runners in the first place. With
 * `allowFailure`, a call GitHub does not answer is a refusal too, never a yes.
 */
async function localRefusal(repo: string, options: RunOptions = {}): Promise<string | undefined> {
  const visibility = (await gh(["api", `repos/${repo}`, "--jq", ".private"], options)).stdout;
  if (visibility === "true") return undefined;
  if (visibility !== "false") return "GitHub did not say whether the repository is private.";
  const policy = (await gh(["api", `repos/${repo}/actions/permissions/fork-pr-contributor-approval`, "--jq", ".approval_policy"], options)).stdout;
  if (policy === ALL_OUTSIDE) return undefined;
  return `The repository is public, and GitHub does not hold outside contributors' workflow runs for approval (the policy is '${policy || "unknown"}', not '${ALL_OUTSIDE}'). ` +
    "Run npm run github:apply from app/ (or Settings → Actions → General → fork pull request workflows → \"Require approval for all external contributors\"), then try again.";
}

async function ensureSafeForLocal(repo: string): Promise<void> {
  const refusal = await localRefusal(repo);
  if (refusal) throw new Error(refusal);
}

async function findRunner(repo: string, name: string): Promise<Runner | undefined> {
  const { stdout } = await gh(["api", "--paginate", "--slurp", `repos/${repo}/actions/runners?per_page=100`]);
  const pages = JSON.parse(stdout) as { runners: Runner[] }[];
  return pages.flatMap(({ runners }) => runners).find((runner) => runner.name === name);
}

async function removeRunner(repo: string, name: string): Promise<void> {
  const runner = await findRunner(repo, name);
  if (runner) await gh(["api", "--method", "DELETE", `repos/${repo}/actions/runners/${runner.id}`]);
}

async function inspect(d: Run, name: string): Promise<Container> {
  const { stdout } = await d(["inspect", "--format", "{{json .State}}", name]);
  return JSON.parse(stdout) as Container;
}

function onStop(requestStop: () => void): () => void {
  process.on("SIGINT", requestStop);
  process.on("SIGTERM", requestStop);
  return () => {
    process.off("SIGINT", requestStop);
    process.off("SIGTERM", requestStop);
  };
}

function checkImagePins(): string {
  const node = readFileSync(appFile(".nvmrc"), "utf8").trim();
  const lock = JSON.parse(readFileSync(appFile("package-lock.json"), "utf8")) as { packages: Record<string, { version: string }> };
  const playwright = lock.packages["node_modules/@playwright/test"].version;
  const dockerfile = readFileSync(join(buildContext, "Dockerfile"), "utf8");
  const smoke = readFileSync(join(root, ".github", "workflows", "verify.yml"), "utf8");
  const pinnedSmoke = /^      image: (mcr\.microsoft\.com\/playwright:[^\s]+)$/m.exec(smoke)?.[1];
  if (!dockerfile.includes(`FROM node:${node}-bookworm@sha256:`) ||
      !pinnedSmoke?.startsWith(`mcr.microsoft.com/playwright:v${playwright}-noble@sha256:`) ||
      !dockerfile.includes(`FROM ${pinnedSmoke} AS verify`)) {
    throw new Error("Update ci/Dockerfile to match app/.nvmrc, app/package-lock.json and Verify's pinned smoke image.");
  }
  return pinnedSmoke;
}

async function build(d: Run, target: "runner" | "verify"): Promise<void> {
  checkImagePins();
  await d(["info", "--format", "{{.OSType}} {{.Architecture}}"], { display: true });
  // A tar on stdin works identically for Docker Desktop and for Docker in the mount-free Linux VM.
  // The verified build context contains only these files, never the checkout or the developer's environment.
  const files = ["Dockerfile", "run-verify.sh", "runner-entry.sh", "runner-guard.sh", "runner-hook.sh"];
  const tarPath = mkdtempSync(join(tmpdir(), "trip-ci-image-"));
  try {
    const tarFile = join(tarPath, "build.tar");
    await run("tar", ["-cf", tarFile, "-C", buildContext, ...files]);
    await d(["build", "--target", target, "--tag", image, "-"], { input: readFileSync(tarFile), display: true });
  } finally {
    rmSync(tarPath, { recursive: true, force: true });
  }
}

async function acquireLane(stopping: () => boolean): Promise<LockHandle> {
  const deadline = Date.now() + 45 * 60_000;
  for (;;) {
    if (stopping()) throw new Error("Cancelled before taking the heavy lane.");
    const lease = tryAcquire(lanePath());
    if (lease) return lease;
    if (Date.now() >= deadline) throw new Error("The host heavy lane stayed occupied for 45 minutes.");
    await delay(1000);
  }
}

async function verify(): Promise<number> {
  let cancelled = false;
  const off = onStop(() => { cancelled = true; });
  const name = `trip-ci-check-${freshId()}`;
  const scratch = mkdtempSync(join(tmpdir(), "trip-ci-check-"));
  let created = false;
  let lease: LockHandle | undefined;
  try {
    const dirty = await run("git", ["status", "--porcelain"]);
    if (dirty.stdout) process.stderr.write("The worktree has uncommitted changes. Verification uses only committed HEAD.\n");
    await build(docker, "verify");
    const bundle = join(scratch, "input.bundle");
    await run("git", ["bundle", "create", bundle, "HEAD"]);
    lease = await acquireLane(() => cancelled);
    await docker(["create", "--name", name, "--init", "--cpus=8", "--memory=12g", "--shm-size=1g", image,
      "timeout", "--kill-after=15s", "45m", "trip-ci-verify"]);
    created = true;
    await docker(["cp", bundle, `${name}:/input.bundle`]);
    if (cancelled) return 130;
    await docker(["start", name]);
    process.stdout.write(`Running ${name}. Logs are available with docker logs -f ${name}.\n`);
    for (;;) {
      const state = await inspect(docker, name);
      if (cancelled || !state.Running) {
        if (cancelled && state.Running) await docker(["stop", "--time", "15", name]);
        await docker(["logs", name], { display: true });
        const result = await inspect(docker, name);
        const code = cancelled ? 130 : result.ExitCode;
        process.stdout.write(`Docker verification exited ${code}${result.OOMKilled ? " (out of memory)" : ""}.\n`);
        return code;
      }
      await delay(1000);
    }
  } catch (error) {
    if (cancelled) return 130;
    throw error;
  } finally {
    try {
      if (created) await removeLocalContainer(name);
      release(lease);
      rmSync(scratch, { recursive: true, force: true });
    } finally {
      off();
    }
  }
}

async function removeLocalContainer(name: string): Promise<void> {
  for (let attempt = 0;; attempt++) {
    try {
      if ((await docker(["rm", "-f", name], { allowFailure: true })).code === 0) return;
      const { stdout } = await docker(["ps", "--all", "--format", "{{.Names}}"]);
      if (!stdout.split(/\s+/).includes(name)) return;
    } catch {
      // A disconnected daemon can still have a running container. Keep the heavy lane until we know it stopped.
    }
    if (attempt === 0) process.stderr.write(`Waiting for Docker to remove ${name}. Reconnect the same Docker engine to finish cleanup.\n`);
    await delay(3000);
  }
}

async function prepareVm(vm: string): Promise<void> {
  // Don't reuse another instance or its Docker state. The random name is recorded before calling Lima.
  await lima(["start", "--tty=false", "--name", vm, join(buildContext, "lima.yaml")], { display: true });
  // Every runner container mounts this folder, filled or not (runnerContainer).
  await guest(vm)(["mkdir", "-p", guestCache]);
  const d = guestDocker(vm);
  await build(d, "runner");
  const smoke = checkImagePins();
  await d(["pull", smoke], { display: true });
  try {
    await runnerContainer(d, "trip-ci-probe", ["--env", `SMOKE_IMAGE=${smoke}`], ["probe"]);
    await d(["start", "--attach", "trip-ci-probe"], { display: true });
  } finally {
    await clearGuest(d);
  }
  process.stdout.write(`Runner image and Docker job-container mounts passed in ${vm}.\n`);
}

async function runnerContainer(d: Run, name: string, env: string[], command: string[] = []): Promise<void> {
  await d(["volume", "create", name]);
  const { stdout: mount } = await d(["volume", "inspect", "--format", "{{.Mountpoint}}", name]);
  if (!mount.startsWith("/var/lib/docker/volumes/") || !mount.endsWith(`/${name}/_data`)) {
    throw new Error("Unexpected Docker volume path in the isolated runner VM.");
  }
  await d(["create", "--name", name, "--init", "--shm-size=1g", "--env", `RUNNER_ROOT=${mount}`,
    "--tmpfs", "/run/trip-ci:mode=0700", "--mount", "type=bind,source=/var/run/docker.sock,target=/var/run/docker.sock",
    "--mount", `type=volume,source=${name},target=${mount}`,
    // The package cache, read-only: a job unpacks from it (scripts/ci-install.ts) and the probe fails if it can write to it.
    "--mount", `type=bind,source=${guestCache},target=${CACHE_DIR},readonly`, ...env, image, "trip-ci-runner", ...command]);
}

/**
 * The package cache (roadmap T.12): one file in the VM, the `node_modules` of a full `npm ci` as a tar, named for main's
 * package-lock.json and package.json (cacheName in ci-install.ts). A job whose two files give that name unpacks it instead
 * of installing; any other installs in full. It is the one thing that outlives a job, so it is made and checked here, on
 * the Mac's side:
 *
 * - Only the controller fills it, in a container of its own, from `main`'s package.json and lockfile as GitHub holds them
 *   (never from a job's checkout). The package's own scripts are left out, so the install runs only what the lockfile names.
 * - A job gets it read-only. A job also holds the VM's Docker socket, though, so read-only alone proves nothing: before
 *   every job the controller compares the tar's hash with the one it recorded on the Mac when it made the tar, and that
 *   the folder holds nothing else. Anything different is thrown away and made again.
 * - It is never needed. When it cannot be made (GitHub, the network), the folder is emptied and jobs install in full.
 * - It fails closed. If the folder cannot be emptied, this throws: `start` then discards the VM and serves from a new
 *   one, so no job is ever given a folder the controller could not vouch for.
 */
async function ensureCache(session: Session, save: () => void): Promise<void> {
  const g = guest(session.vm);
  const started = Date.now();
  try {
    const file = async (path: string) => (await gh(["api", "-H", "Accept: application/vnd.github.raw", `repos/${session.repo}/contents/${path}?ref=main`])).bytes;
    const lock = await file("app/package-lock.json");
    const pkg = (await file("app/package.json")).toString();
    const name = cacheName(lock, pkg);
    const lockSum = name.split("-")[0];
    const tar = `${guestCache}/${name}`;
    if (session.cache?.lock === name) {
      const sum = await g(["sha256sum", tar], { allowFailure: true });
      const held = await g(["ls", "-A", guestCache], { allowFailure: true });
      if (sum.code === 0 && sum.stdout.split(/\s+/)[0] === session.cache.tar && held.stdout === name) return;
      process.stderr.write("The package cache is not as the controller left it: making it again.\n");
    }
    delete session.cache;
    save();
    await g(["find", guestCache, "-mindepth", "1", "-delete"]);
    const scratch = mkdtempSync(join(tmpdir(), "trip-ci-cache-"));
    try {
      writeFileSync(join(scratch, "package.json"), withoutScripts(pkg));
      writeFileSync(join(scratch, "package-lock.json"), lock);
      await run("tar", ["--no-xattrs", "-cf", join(scratch, "in.tar"), "-C", scratch, "package.json", "package-lock.json"]);
      process.stdout.write(`Making the package cache for main's lockfile (${lockSum.slice(0, 12)}).\n`);
      await guestDocker(session.vm)(["run", "--rm", "-i", "--mount", `type=bind,source=${guestCache},target=/out`, image, "bash", "-euc",
        `mkdir -p /work/app && cd /work/app && tar -xf - && echo "${lockSum}  package-lock.json" | sha256sum --quiet -c - && npm ci --no-audit --no-fund && tar -cf /out/${name}.new node_modules && mv /out/${name}.new /out/${name}`],
        { input: readFileSync(join(scratch, "in.tar")), display: true });
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
    session.cache = { lock: name, tar: (await g(["sha256sum", tar])).stdout.split(/\s+/)[0] };
    save();
    process.stdout.write(`The package cache is ready (${Math.round((Date.now() - started) / 1000)} s).\n`);
  } catch (error) {
    process.stderr.write(`The package cache was not made (${error instanceof Error ? error.message.split("\n")[0] : String(error)}): jobs install in full.\n`);
    delete session.cache;
    save();
    // Not allowed to fail: a folder that cannot be emptied may hold a tar a job changed, and the next job would unpack it.
    await g(["find", guestCache, "-mindepth", "1", "-delete"]);
  }
}

/** This daemon belongs only to the disposable CI VM. Drop the runner and anything its job left behind. */
async function clearGuest(d: Run): Promise<void> {
  const { stdout } = await d(["ps", "--all", "--quiet"]);
  if (stdout) await d(["rm", "-f", ...stdout.split(/\s+/)]);
  await d(["volume", "prune", "--all", "--force"]);
  await d(["network", "prune", "--force"]);
}

async function removeVm(vm: string): Promise<void> {
  const { stdout } = await lima(["list", "--format", "{{.Name}}"]);
  if (stdout.split(/\s+/).includes(vm)) await lima(["delete", "--force", vm], { display: true });
}

async function register(d: Run, session: Session, name: string, role: Role): Promise<void> {
  await runnerContainer(d, name, ["--env", `RUNNER_REPO=${session.repo}`, "--env", `RUNNER_NAME=${name}`,
    "--env", `RUNNER_LABEL=${roles[role].label}`]);
  await d(["start", name]);
  const { stdout: token } = await gh(["api", "--method", "POST", `repos/${session.repo}/actions/runners/registration-token`, "--jq", ".token"]);
  if (!token) throw new Error("GitHub did not return a runner registration token.");
  await d(["exec", "-i", name, "sh", "-ec", "umask 077; cat >/run/trip-ci/token.new; mv /run/trip-ci/token.new /run/trip-ci/token"], { input: `${token}\n` });
}

async function serveJob(session: Session, name: string, role: Role, stopping: () => boolean): Promise<void> {
  const d = guestDocker(session.vm);
  let lease: LockHandle | null = null;
  try {
    await register(d, session, name, role);
    session.phase = "listening";
    saveSession(role, session);
    for (;;) {
      const state = await inspect(d, name);
      if (!state.Running) {
        await d(["logs", name], { display: true });
        if (state.ExitCode) throw new Error(`Runner listener exited ${state.ExitCode}${state.OOMKilled ? " (out of memory)" : ""}.`);
        break;
      }
      // If the runner has no lease, even a just-assigned deploy job is blocked in the trusted pre-job hook.
      if (stopping()) {
        session.phase = "draining";
        saveSession(role, session);
        if (!lease) break;
      }
      if (!lease && (await d(["exec", name, "test", "-f", "/run/trip-ci/request"], { allowFailure: true })).code === 0) {
        lease = tryAcquire(lanePath());
        if (lease) {
          session.phase = "working";
          saveSession(role, session);
          await d(["exec", name, "touch", "/run/trip-ci/lease"]);
        }
      }
      await delay(1000);
    }
  } finally {
    // A listener or SSH failure during a leased job must not turn into an interrupted migration. Wait for the
    // container to finish before cleaning the VM and return the credential-free registration to GitHub.
    if (lease) await waitForFinish(d, name);
    try {
      await clearGuest(d);
    } catch (error) {
      // An unclean daemon must not host the next job. Discard the whole VM before returning the lane.
      await removeVmAfterCleanupFailure(session.vm);
      throw error;
    } finally {
      release(lease);
      await removeRunner(session.repo, name);
    }
  }
}

async function removeVmAfterCleanupFailure(vm: string): Promise<void> {
  for (let attempt = 0;; attempt++) {
    try {
      await removeVm(vm);
      return;
    } catch {
      if (attempt === 0) process.stderr.write(`Waiting to clean up ${vm}. Resolve the Lima connection to finish cleanup.\n`);
    }
    await delay(3000);
  }
}

async function waitForFinish(d: Run, name: string): Promise<void> {
  for (let attempt = 0;; attempt++) {
    try {
      if (!(await inspect(d, name)).Running) return;
    } catch {
      // A transient SSH failure is not evidence a deploy is done.
      if (attempt === 0) process.stderr.write("Unable to inspect the job. Waiting for the VM connection before cleaning it up.\n");
    }
    await delay(3000);
  }
}

/** How many times in a row `start` begins again after a runner fails, before it gives up. A job served resets the count. */
const RECOVERIES = 20;
/** The first wait between checks that GitHub answers; it doubles up to a minute. The tests shorten it. */
const RETRY_MS = Number(process.env.CI_LOCAL_RETRY_MS) || 5000;

/**
 * Keep the Mac from idle-sleeping while a controller serves jobs: a sleeping Mac loses the runner's registration.
 * `-w` ends caffeinate with this process. Closing the lid on battery still sleeps; the loop in `start` covers that.
 */
function stayAwake(): void {
  if (process.platform !== "darwin") return;
  const child = spawn("caffeinate", ["-i", "-w", String(process.pid)], { detached: true, stdio: "ignore" });
  child.on("error", () => process.stderr.write("caffeinate did not start: the Mac may sleep while the runner is up.\n"));
  child.unref();
}

/** Returns once GitHub answers for this repository (and this Mac may still serve it: localRefusal), or a stop is asked for. */
async function waitForGitHub(repo: string, stopping: () => boolean): Promise<void> {
  for (let wait = RETRY_MS; !stopping(); wait = Math.min(wait * 2, 60_000)) {
    if (!(await localRefusal(repo, { allowFailure: true }))) return;
    await delay(wait);
  }
}

async function start(role: Role): Promise<void> {
  const lock = tryAcquire(sessionLock(role));
  if (!lock) throw new Error(`The ${role} runner already has a local controller.`);
  let session: Session | undefined;
  const stopping = () => existsSync(stopPath(role));
  const off = onStop(() => writeFileSync(stopPath(role), ""));
  try {
    if (loadSession(role)) throw new Error(`Recover the previous ${role} runner first with: stop ${role}.`);
    rmSync(stopPath(role), { force: true });
    const repo = await repoName();
    await ensureSafeForLocal(repo);
    session ={ repo, vm: `trip-ci-${role}-${freshId()}`, phase: "preparing" };
    saveSession(role, session);
    await prepareVm(session.vm);
    stayAwake();
    let failed = 0;
    let ready = true;
    while (!stopping()) {
      try {
        if (!ready) {
          // A sleep or a dropped network ends the listener and fails the calls to GitHub (2026-11-30: the controller
          // exited and jobs sat queued until someone restarted it). serveJob has already waited for a leased job to end
          // and cleared the guest, so nothing is running: wait for GitHub, then serve again from a new VM. A failure
          // anywhere in here (the old registration, the VM, its image pull) is one more try, not an exit. The session
          // file names the runner and the VM still to remove, so the next try, or `stop`, finishes the cleanup.
          await waitForGitHub(session.repo, stopping);
          if (stopping()) break;
          if (session.runner) await removeRunner(session.repo, session.runner);
          delete session.runner;
          saveSession(role, session);
          await removeVm(session.vm);
          session.vm = `trip-ci-${role}-${freshId()}`;
          session.phase = "preparing";
          saveSession(role, session);
          await prepareVm(session.vm);
          ready = true;
        }
        // Only the verify runner's jobs install with scripts/ci-install.ts; the deploy job's folder stays empty.
        if (role === "verify") await ensureCache(session, () => saveSession(role, session as Session));
        if (stopping()) break;
        // Asked again before every registration, not only at start: a repository made public without the approval
        // setting stops getting jobs from this Mac until it has it (the catch below waits for that).
        await ensureSafeForLocal(session.repo);
        session.runner = `${session.vm}-${freshId()}`;
        session.phase = "preparing";
        saveSession(role, session);
        await serveJob(session, session.runner, role, stopping);
        failed = 0;
        delete session.runner;
        saveSession(role, session);
      } catch (error) {
        if (stopping() || ++failed > RECOVERIES) throw error;
        ready = false;
        process.stderr.write(`${error instanceof Error ? error.message : String(error)}\nThe ${role} runner stopped (try ${failed} of ${RECOVERIES}). Waiting for GitHub, then starting a new runner in a new VM.\n`);
        await delay(RETRY_MS);
      }
    }
  } finally {
    try {
      if (session) {
        await removeVm(session.vm);
        // Leave enough state for `stop` to retry an unsuccessful GitHub cleanup.
        if (!session.runner) rmSync(sessionPath(role), { force: true });
      }
    } finally {
      release(lock);
      off();
    }
  }
}

async function stop(role: Role): Promise<void> {
  if (activeController(role)) {
    writeFileSync(stopPath(role), "");
    process.stdout.write(`Draining the ${role} runner. Any job that took the heavy lane may finish.\n`);
    while (activeController(role)) await delay(1000);
  }
  const lock = tryAcquire(sessionLock(role));
  if (!lock) throw new Error(`The ${role} controller changed. Retry stop.`);
  try {
    const session = loadSession(role);
    if (session?.runner && (await findRunner(session.repo, session.runner))?.busy) {
      throw new Error(`The previous ${role} runner still has a job. Check the GitHub run before recovering it.`);
    }
    if (session) {
      await removeVm(session.vm);
      if (session.runner) await removeRunner(session.repo, session.runner);
      rmSync(sessionPath(role));
    }
    rmSync(stopPath(role), { force: true });
  } finally {
    release(lock);
  }
}

async function status(role: Role): Promise<void> {
  const repo = await repoName();
  const { stdout } = await gh(["variable", "list", "--repo", repo, "--json", "name,value"]);
  const mode = (JSON.parse(stdout) as { name: string; value: string }[]).find(({ name }) => name === roles[role].variable)?.value || "hosted";
  const session = loadSession(role);
  const runner = session?.runner ? await findRunner(session.repo, session.runner) : undefined;
  const controller = activeController(role) ? session?.phase ?? "starting" : "stopped";
  process.stdout.write(`${role}: mode=${mode}, controller=${controller}, GitHub runner=${runner?.status ?? "absent"}${runner?.busy ? " (busy)" : ""}\n`);
}

async function setMode(role: Role, mode: Mode): Promise<void> {
  const repo = await repoName();
  if (mode === "local") {
    const session = loadSession(role);
    if (!session?.runner || session.repo !== repo || session.phase !== "listening" || existsSync(stopPath(role)) || !activeController(role)) {
      throw new Error(`The ${role} runner is not listening. Run start ${role} and wait for readiness.`);
    }
    await ensureSafeForLocal(repo);
    const runner = await findRunner(repo, session.runner);
    if (runner?.status !== "online" || runner.busy || !runner.labels.some(({ name }) => name === roles[role].label) ||
        !(await inspect(guestDocker(session.vm), session.runner)).Running ||
        !activeController(role) || loadSession(role)?.runner !== session.runner || existsSync(stopPath(role))) {
      throw new Error(`GitHub does not have a ready, idle ${roles[role].label} runner.`);
    }
  }
  await gh(["variable", "set", roles[role].variable, "--body", mode, "--repo", repo]);
  process.stdout.write(`${roles[role].variable}=${mode} for new workflow runs.\n`);
}

const usage = `Usage from app/: npm run ci:local -- <command>
  verify                    Run verification on the committed HEAD in Docker
  preflight                 Build and probe the isolated runner VM and its package cache, without GitHub registration
  start verify|deploy       Serve one job at a time in a foreground controller
  status verify|deploy      Read routing and registration status
  stop verify|deploy        Drain and remove the controller's runner and VM
  mode verify|deploy hosted|local
                            Select routing for new workflow runs`;

async function main(args: string[]): Promise<number> {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const [command, role, mode] = args;
  if (command === "verify" && args.length === 1) return verify();
  if (command === "preflight" && args.length === 1) {
    const vm = `trip-ci-probe-${freshId()}`;
    const off = onStop(() => process.stderr.write("Finishing the probe before removing its VM.\n"));
    try {
      await prepareVm(vm);
      // The package cache, made as `start verify` makes it, then checked as it is before each job (reads main from GitHub).
      const trial: Session = { repo: await repoName(), vm, phase: "preparing" };
      await ensureCache(trial, () => {});
      const made = trial.cache;
      await ensureCache(trial, () => {});
      if (!made) process.stdout.write("Package cache: not made (see above). Jobs would install in full.\n");
      else if (trial.cache?.tar !== made.tar) throw new Error("The package cache did not pass its own check straight after it was made.");
      else process.stdout.write(`Package cache: made for lockfile ${made.lock.slice(0, 12)}, and found unchanged on the next check.\n`);
    } finally {
      off();
      await removeVm(vm);
    }
    return 0;
  }
  if (args.length === 2 && (role === "verify" || role === "deploy")) {
    if (command === "start") await start(role);
    else if (command === "stop") await stop(role);
    else if (command === "status") await status(role);
    else throw new Error(usage);
  } else if (args.length === 3 && command === "mode" && (role === "verify" || role === "deploy") && (mode === "hosted" || mode === "local")) {
    await setMode(role, mode);
  } else if (args.length === 0 || command === "--help") {
    process.stdout.write(`${usage}\n`);
  } else {
    throw new Error(usage);
  }
  return 0;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
