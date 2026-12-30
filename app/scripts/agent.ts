/**
 * The routine's way in (roadmap 5.0), from the command line: the work queue, claiming a run for one trip, and letting it go.
 *
 *   npm run agent -- queue                       the trips with waiting work (counts only)
 *   npm run agent -- claim <trip id>             take that trip's lock and save the run (TRIP_API_URL, TRIP_RUN_ID, TRIP_RUN_TOKEN) in a private
 *                                                file (scripts/run-claim.ts) that the other tools read, so it survives the fresh shell of
 *                                                each call; `release` deletes it. The token is not printed (--json prints the run, token included)
 *   npm run agent -- context                     the claimed trip's context (TRIP_API_URL + TRIP_RUN_TOKEN): settings, profile, roster…
 *   npm run agent -- call GET|POST /api/triage/<route> [--body <file.json>]  a Trip API triage route the other commands do not cover (the
 *                                                themes, a resource's file), with the run's token from the saved claim: no `curl` and no `$TRIP_RUN_TOKEN`
 *   npm run agent -- kickoff research|draft      a new trip's kickoff (roadmap 5.7): research and route sketches done, or the draft done
 *   npm run agent -- icon <prompt file> [--out d] a trip icon candidate from the image model (roadmap 5.13, scripts/icon.ts): prints its id
 *   npm run agent -- release <run id> [--failed] end the run; --failed leaves its work unseen, so the next run picks it up
 *   npm run agent -- report <file.md> [--kind problem|idea]  something wrong with the engine that every trip would hit, for the
 *                                                maintainer: a GitHub issue (first line the title, the rest the body); TRIP_RUN_ID
 *                                                names the run, released or not; prints the report's id
 *   npm run agent -- look-preview <theme.json> [--out d]  draw a look (its emblem, drawing and backdrop) as PNGs to look at before
 *                                                proposing it (roadmap 5.17, scripts/look-preview.ts); local only, no token
 *
 * `PORTAL_URL` is the portal's address (https://<portal host>); `AGENT_TOKEN` is the platform agent token, from the environment only.
 * The Access service token (CF_ACCESS_CLIENT_ID, CF_ACCESS_CLIENT_SECRET) is sent when it is set. Exit code: 0 done, 1 refused, 2 usage.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseReportFile, type RoutineReportAnswer, RoutineReportBodySchema } from "../src/shared/routine-report";
import { type Flags, unknownFlag, wantsHelp } from "./cli-flags";
import { iconCommand } from "./icon";
import { lookPreviewCommand } from "./look-preview";
import { type ApiConfig, ApiError, headersFor } from "./import/api";
import { UsageError, type Io } from "./plan";
import { deleteClaim, liveClaim, claimPath, withClaim, writeClaim } from "./run-claim";

interface QueueRow {
  trip: string;
  hostname: string;
  ready: boolean;
  stuck: boolean;
  locked: boolean;
  counts: Record<string, number>;
  oldest_at: string | null;
}

function access(env: Record<string, string | undefined>): Record<string, string> {
  return env.CF_ACCESS_CLIENT_ID && env.CF_ACCESS_CLIENT_SECRET ? { "CF-Access-Client-Id": env.CF_ACCESS_CLIENT_ID, "CF-Access-Client-Secret": env.CF_ACCESS_CLIENT_SECRET } : {};
}

async function portal<T>(cfg: ApiConfig, method: string, route: string, body?: unknown): Promise<T> {
  const token = cfg.env.AGENT_TOKEN;
  if (!token) throw new UsageError("Set AGENT_TOKEN (the platform agent token) in the environment.");
  const base = (cfg.env.PORTAL_URL || "").replace(/\/+$/, "");
  if (!base) throw new UsageError("Set PORTAL_URL (https://<portal host>) in the environment.");
  const res = await cfg.fetch(`${base}/api/agent${route}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...access(cfg.env), ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new ApiError(`${method} /api/agent${route} -> ${res.status}: ${json.error ?? ""}`, res.status);
  return json;
}

/** A trip's address: https, except beside a portal on this machine (`npm run preview:local`), where it is that portal's own http and port. */
export function tripAddress(portalUrl: string, hostname: string): string {
  const local = /^http:\/\/(?:[a-z0-9-]+\.)*localhost(:\d+)?\/*$/i.exec(portalUrl);
  return local && /(?:^|\.)localhost$/i.test(hostname) ? `http://${hostname}${local[1] ?? ""}` : `https://${hostname}`;
}

const USAGE =
  "usage: agent queue | claim <trip id> | context | kickoff research|draft | call GET|POST <route> [--body <file>] | icon <prompt file> [--out <dir>] | look-preview <theme.json> [--out <dir>] | report <file.md> [--kind problem|idea] | release <run id> [--failed]   (add --json for JSON)";

/** The flags of the commands that change something or answer as JSON (`icon` and `look-preview` check their own). */
const FLAGS: Record<string, Flags> = {
  queue: { bare: ["json"] },
  claim: { bare: ["json"] },
  context: { bare: ["json"] },
  kickoff: { bare: ["json"] },
  call: { value: ["body"], bare: ["json"] },
  report: { value: ["kind"], bare: ["json"] },
  release: { bare: ["failed", "json"] },
};

export async function agent(argv: string[], cfg: ApiConfig, io: Io): Promise<number> {
  const [cmd, ...rest] = argv;
  if (wantsHelp(argv)) {
    io.out(USAGE);
    return 0;
  }
  const unknown = Object.hasOwn(FLAGS, cmd ?? "") ? unknownFlag(rest, FLAGS[cmd]) : undefined;
  if (unknown) throw new UsageError(`agent ${cmd} has no ${unknown}. Nothing was done.\n${USAGE}`);
  const asJson = rest.includes("--json");
  switch (cmd) {
    case "queue": {
      const { trips } = await portal<{ trips: QueueRow[] }>(cfg, "GET", "/queue");
      if (asJson) io.out(JSON.stringify(trips, null, 2));
      else if (!trips.length) io.out("nothing is waiting");
      else
        for (const t of trips) {
          const counts = Object.entries(t.counts).filter(([, n]) => n > 0).map(([k, n]) => `${k} ${n}`).join(", ") || "changes";
          io.out(`${t.trip}\t${t.locked ? "locked" : t.ready ? "ready" : "quiet"}${t.stuck ? " (stuck)" : ""}\t${counts}\t${t.oldest_at ?? "-"}`);
        }
      return 0;
    }
    case "claim": {
      const trip = rest.find((a) => !a.startsWith("--"));
      if (!trip) throw new UsageError("usage: agent claim <trip id>");
      // One file holds one claim: a second session on this machine would overwrite the first and silently send its commands to the wrong trip.
      const held = liveClaim(cfg.env);
      if (held)
        throw new UsageError(`A claim is already saved (run ${held.run}, ${claimPath(cfg.env)}). Run \`agent release ${held.run}\` first, or give this session its own TRIP_CLAIM_FILE.`);
      const r = await portal<{ run: string; token: string; expires_at: string; trip: { id: string; hostname: string } }>(cfg, "POST", "/runs", { trip });
      const address = tripAddress(cfg.env.PORTAL_URL ?? "", r.trip.hostname);
      // Each Bash call of a cloud session is a fresh shell, so the exports below are lost by the next command: keep the claim for the run (scripts/run-claim.ts).
      let saved = true;
      try {
        writeClaim({ api_url: address, run: r.run, token: r.token, expires_at: r.expires_at }, cfg.env);
      } catch {
        saved = false;
      }
      if (asJson) io.out(JSON.stringify(r));
      // Saved: the token stays in the private file, not in the session's output. Not saved: the exports are the only copy.
      else if (saved) io.out(`claimed ${r.run} for ${r.trip.id}: saved for this run's later commands, expires ${r.expires_at}`);
      else io.out([`export TRIP_API_URL=${address}`, `export TRIP_RUN_ID=${r.run}`, `export TRIP_RUN_TOKEN=${r.token}`, `# expires ${r.expires_at}; NOT saved: set these in each command`].join("\n"));
      return 0;
    }
    case "release": {
      const run = rest.find((a) => !a.startsWith("--")) || cfg.env.TRIP_RUN_ID;
      if (!run) throw new UsageError("usage: agent release [<run id>] [--failed]");
      const r = await portal<{ note?: string; failed?: boolean }>(cfg, "POST", `/runs/${encodeURIComponent(run)}/release`, { failed: rest.includes("--failed") });
      deleteClaim(cfg.env, run);
      io.out(r.note ? `${run}: ${r.note}` : `${run}: released${r.failed ? " (failed: its work stays waiting)" : ""}`);
      return 0;
    }
    case "call": {
      const [method, route] = rest.filter((a) => !a.startsWith("--"));
      const at = rest.indexOf("--body");
      const bodyFile = at >= 0 ? rest[at + 1] : undefined;
      const usage = "usage: agent call GET|POST /api/triage/<route> [--body <file.json>]";
      if ((method !== "GET" && method !== "POST") || !route?.startsWith("/api/triage/") || route.includes("..") || (at >= 0 && !bodyFile)) throw new UsageError(usage);
      let body: string | undefined;
      try {
        body = bodyFile ? readFileSync(bodyFile, "utf8") : undefined;
      } catch {
        throw new UsageError(`cannot read ${bodyFile}`);
      }
      const res = await cfg.fetch(`${cfg.base}${route}`, { method, headers: { ...headersFor(cfg, "plan"), ...(body === undefined ? {} : { "content-type": "application/json" }) }, body });
      if (!res.ok) throw new ApiError(`${method} ${route} -> ${res.status}: ${(await res.text()).slice(0, 300)}`, res.status);
      io.out(await res.text());
      return 0;
    }
    case "kickoff": {
      const stage = rest.find((a) => !a.startsWith("--"));
      if (stage !== "research" && stage !== "draft") throw new UsageError("usage: agent kickoff research|draft");
      const res = await cfg.fetch(`${cfg.base}/api/triage/kickoff`, { method: "POST", headers: { ...headersFor(cfg, "plan"), "content-type": "application/json" }, body: JSON.stringify({ stage }) });
      if (!res.ok) throw new ApiError(`POST /api/triage/kickoff -> ${res.status}`, res.status);
      io.out(stage === "draft" ? "kickoff done: the first plan is a draft for the owner to publish" : "kickoff: research done, route sketches with the owner");
      return 0;
    }
    case "icon":
      // A trip icon candidate from the image model (roadmap 5.13, scripts/icon.ts): prints its id for an owner proposal.
      return iconCommand(rest, cfg, io);
    case "look-preview":
      // A look drawn as PNGs to look at before proposing it (roadmap 5.17, scripts/look-preview.ts): local, no network.
      return lookPreviewCommand(rest, io);
    case "report":
      return reportCommand(rest, cfg, io);
    case "context": {
      const res = await cfg.fetch(`${cfg.base}/api/triage/context`, { headers: headersFor(cfg, "plan") });
      if (!res.ok) throw new ApiError(`GET /api/triage/context -> ${res.status}`, res.status);
      io.out(JSON.stringify(await res.json(), null, 2));
      return 0;
    }
    default:
      throw new UsageError(USAGE);
  }
}

/**
 * `agent report <file.md> [--kind problem|idea]`: file what the run found wrong with the engine (every trip would hit it) for the
 * maintainer, as a GitHub issue the Worker makes (POST /api/agent/runs/:run/reports). The file's first line is the title, the rest the
 * body. The run is TRIP_RUN_ID, as `claim` set it; the run may already be released. Prints the report's id, and says so plainly when
 * the report is kept but its issue is not made yet (the engine keeps trying).
 */
async function reportCommand(rest: string[], cfg: ApiConfig, io: Io): Promise<number> {
  const usage = "usage: agent report <file.md> [--kind problem|idea]   (TRIP_RUN_ID names the run)";
  const at = rest.indexOf("--kind");
  const kind = at >= 0 ? rest[at + 1] : "problem";
  const file = rest.find((a, i) => !a.startsWith("--") && (at < 0 || i !== at + 1));
  if (!file || (at >= 0 && !kind)) throw new UsageError(usage);
  const run = cfg.env.TRIP_RUN_ID;
  if (!run) throw new UsageError("Set TRIP_RUN_ID (the run, as `agent claim` printed it) in the environment.");
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    throw new UsageError(`cannot read ${file}`);
  }
  const body = RoutineReportBodySchema.safeParse({ kind, ...parseReportFile(text) });
  if (!body.success) throw new UsageError(`${usage}\n${body.error.issues.map((i) => `${i.path.join(".") || "report"}: ${i.message}`).join("\n")}`);
  const r = await portal<RoutineReportAnswer>(cfg, "POST", `/runs/${encodeURIComponent(run)}/reports`, body.data);
  if (rest.includes("--json")) io.out(JSON.stringify(r));
  else if (r.duplicate) io.out(`${r.id}: this run filed that title already${r.issue ? ` (issue #${r.issue})` : " (kept, its issue not made yet)"}`);
  else if (r.issue) io.out(`${r.id}: filed as issue #${r.issue}`);
  else io.out(`${r.id}: kept, but NOT delivered yet: the engine makes the GitHub issue when it can (it tries again every few minutes)`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const env = withClaim(process.env);
  const io: Io = { out: (line) => process.stdout.write(`${line}\n`) };
  agent(process.argv.slice(2), { base: (env.TRIP_API_URL || "http://localhost:5173").replace(/\/+$/, ""), env, fetch }, io).then(
    (code) => process.exit(code),
    (e) => {
      process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
      process.exit(e instanceof UsageError ? 2 : 1);
    },
  );
}
