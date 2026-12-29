/**
 * Bootstrap and inspect accounts (roadmap 2.4, 2.6): with no accounts nobody can invite, so the first owner is made here, by
 * the person who runs the engine, straight in the shared database.
 *
 *   npx tsx scripts/account-admin.ts invite <email> --trip <tripId> --role owner|traveler|follower --name "<display name>" [--remote]
 *   npx tsx scripts/account-admin.ts grant <email> platform.admin|trips.create [--max-trips <n>] [--remote]
 *   npx tsx scripts/account-admin.ts owner <email> --name "<display name>" [--remote]
 *   npx tsx scripts/account-admin.ts list [--remote]
 *
 *   invite   writes a pending invitation (expires in 7 days) and PRINTS its accept link. It sends nothing: give the link to the
 *            person, or have an owner invite them from the app, which emails it. The trip must exist (npm run trips).
 *            The display name must be the name the trip's data already uses for the person (trip settings: travelers).
 *   grant    an account grant. The person must already have an account (they have accepted an invitation and signed in once).
 *   owner    the deployment's first owner, with no trip yet (roadmap O.21a; `npm run setup` runs it): makes the account when the address
 *            has none, then grants it platform.admin and trips.create. They sign in at the portal with an emailed code (an account
 *            that exists may sign in) and make the first trip there. Safe to run again: an existing account and its grants are kept.
 *   list     accounts (with their grants and trip counts) and pending invitations. Shows email addresses: it is for the operator.
 *   --remote the deployed database (binding DB). Without it the local database in .wrangler/state. Nothing reaches
 *            Cloudflare unless --remote is given. --persist-to <dir> (local only) and --port <n> (the local link's port) exist for tests.
 *
 * Same safe-SQL approach as scripts/trip-admin.ts: every value is quoted here, the SQL goes to `wrangler d1 execute` as a
 * temporary --file, and no value is ever on a shell command line. The token is random (256 bits); only its SHA-256 is stored,
 * exactly as the Worker stores it (worker/accounts.ts hashToken).
 */
import { wranglerRows } from "./wrangler-json";
import { createHash, randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { quote, runSql } from "./trip-admin";

export const ROLES = ["owner", "traveler", "follower"] as const;
export const GRANTS = ["platform.admin", "trips.create"] as const;
export const INVITATION_DAYS = 7;

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
export const newToken = () => randomBytes(32).toString("base64url");
const lower = (s: string) => s.trim().toLowerCase();
const EMAIL = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[a-z]{2,}$/i;

/** Withdraws an older pending invitation for the same address and trip, then adds the new one. Two statements, one file. */
export function inviteSql(o: { tripId: string; email: string; role: (typeof ROLES)[number]; name: string; token: string; id?: string; now?: Date }): string {
  const email = lower(o.email);
  if (!EMAIL.test(email)) throw new Error("invite: that is not an email address");
  if (!(ROLES as readonly string[]).includes(o.role)) throw new Error(`invite: --role must be one of ${ROLES.join(", ")}`);
  const name = o.name.trim();
  if (!name || name.length > 60) throw new Error("invite: --name must be 1 to 60 characters");
  const now = o.now ?? new Date();
  const at = now.toISOString();
  const expires = new Date(now.getTime() + INVITATION_DAYS * 86_400_000).toISOString();
  const id = o.id ?? `inv-${randomBytes(9).toString("base64url")}`;
  return (
    `UPDATE invitations SET revoked_at=${quote(at)} WHERE trip_id=${quote(o.tripId)} AND email=${quote(email)} AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at>${quote(at)};\n` +
    `INSERT INTO invitations (id,trip_id,email,role,display_name,invited_by,token_hash,created_at,expires_at) VALUES (${quote(id)},${quote(o.tripId)},${quote(email)},${quote(o.role)},${quote(name)},NULL,${quote(hashToken(o.token))},${quote(at)},${quote(expires)});\n`
  );
}

export function grantSql(o: { userId: string; grant: (typeof GRANTS)[number]; maxTrips?: number | null; now?: Date }): string {
  if (!(GRANTS as readonly string[]).includes(o.grant)) throw new Error(`grant: one of ${GRANTS.join(", ")}`);
  if (o.maxTrips != null && (!Number.isInteger(o.maxTrips) || o.maxTrips < 1)) throw new Error("grant: --max-trips must be a whole number of at least 1");
  return (
    `INSERT INTO account_grants (user_id,"grant",max_trips,granted_by,created_at) VALUES (${quote(o.userId)},${quote(o.grant)},${o.maxTrips ?? "NULL"},NULL,${quote((o.now ?? new Date()).toISOString())})\n` +
    `ON CONFLICT (user_id,"grant") DO UPDATE SET max_trips=excluded.max_trips;\n`
  );
}

/**
 * The first owner: an account row when the address has none (Better Auth's own `user` table; the code sign-in marks it verified
 * at the first sign-in), then both account grants. Every statement leaves what is already there alone, so a second run changes nothing.
 */
export function ownerSql(o: { email: string; name: string; id?: string; now?: Date }): string {
  const email = lower(o.email);
  if (!EMAIL.test(email)) throw new Error("owner: that is not an email address");
  const name = o.name.trim();
  if (!name || name.length > 60) throw new Error("owner: --name must be 1 to 60 characters");
  const at = quote((o.now ?? new Date()).toISOString());
  const id = o.id ?? randomBytes(24).toString("base64url");
  return (
    `INSERT INTO "user" (id,name,email,emailVerified,createdAt,updatedAt) VALUES (${quote(id)},${quote(name)},${quote(email)},0,${at},${at}) ON CONFLICT(email) DO NOTHING;\n` +
    GRANTS.map((g) => `INSERT INTO account_grants (user_id,"grant",max_trips,granted_by,created_at) SELECT id,${quote(g)},NULL,NULL,${at} FROM "user" WHERE email=${quote(email)} ON CONFLICT (user_id,"grant") DO NOTHING;\n`).join("")
  );
}

export const tripHostnameSql = (tripId: string) => `SELECT hostname FROM trips WHERE id=${quote(tripId)};\n`;
export const userIdSql = (email: string) => `SELECT id FROM "user" WHERE email=${quote(lower(email))};\n`;
export const LIST_ACCOUNTS_SQL =
  `SELECT u.email AS email, u.name AS name, COALESCE((SELECT group_concat("grant", ',') FROM account_grants g WHERE g.user_id=u.id),'') AS grants, ` +
  `(SELECT COUNT(*) FROM trip_members m WHERE m.user_id=u.id) AS trips FROM "user" u ORDER BY u."createdAt", u.id;\n`;
export const LIST_INVITATIONS_SQL =
  `SELECT trip_id, email, role, display_name, expires_at FROM invitations WHERE accepted_at IS NULL AND revoked_at IS NULL AND expires_at>${quote("%NOW%")} ORDER BY created_at;\n`;

export interface Args {
  command: "invite" | "grant" | "owner" | "list";
  email?: string;
  trip?: string;
  role?: (typeof ROLES)[number];
  name?: string;
  grant?: (typeof GRANTS)[number];
  maxTrips?: number;
  remote: boolean;
  persistTo?: string;
  port: number;
}

export function parseArgs(argv: string[]): Args {
  const flags = new Map<string, string | true>();
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--remote") flags.set("remote", true);
    else if (["--trip", "--role", "--name", "--max-trips", "--persist-to", "--port"].includes(a)) {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`${a} needs a value`);
      flags.set(a.slice(2), v);
    } else if (a.startsWith("--")) throw new Error(`Unknown option ${a}`);
    else positional.push(a);
  }
  const [command, ...rest] = positional;
  const remote = flags.get("remote") === true;
  const persistTo = typeof flags.get("persist-to") === "string" ? (flags.get("persist-to") as string) : undefined;
  if (remote && persistTo) throw new Error("--persist-to is for the local database only");
  const port = flags.has("port") ? Number(flags.get("port")) : 5173;
  const base = { remote, persistTo, port };
  if (command === "list") {
    if (rest.length) throw new Error("list takes no arguments");
    return { command, ...base };
  }
  if (command === "invite") {
    const [email, ...more] = rest;
    const trip = flags.get("trip");
    const role = flags.get("role");
    const name = flags.get("name");
    if (!email || more.length || typeof trip !== "string" || typeof role !== "string" || typeof name !== "string") throw new Error('usage: invite <email> --trip <tripId> --role owner|traveler|follower --name "<display name>" [--remote]');
    if (!(ROLES as readonly string[]).includes(role)) throw new Error(`--role must be one of ${ROLES.join(", ")}`);
    return { command, email, trip, role: role as Args["role"], name, ...base };
  }
  if (command === "owner") {
    const [email, ...more] = rest;
    const name = flags.get("name");
    if (!email || more.length || typeof name !== "string") throw new Error('usage: owner <email> --name "<display name>" [--remote]');
    return { command, email, name, ...base };
  }
  if (command === "grant") {
    const [email, grant, ...more] = rest;
    if (!email || !grant || more.length) throw new Error("usage: grant <email> platform.admin|trips.create [--max-trips <n>] [--remote]");
    if (!(GRANTS as readonly string[]).includes(grant)) throw new Error(`grant must be one of ${GRANTS.join(", ")}`);
    const max = flags.get("max-trips");
    return { command, email, grant: grant as Args["grant"], maxTrips: typeof max === "string" ? Number(max) : undefined, ...base };
  }
  throw new Error("usage: account-admin.ts invite | grant | owner | list (see the header of this file)");
}

const rows = wranglerRows;

export function main(argv: string[], deps = { runSql }): number {
  const args = parseArgs(argv);
  const where = args.remote ? "the deployed database" : "the local database";
  const run = (sql: string, json = false) => deps.runSql(sql, { remote: args.remote, persistTo: args.persistTo, json });
  if (args.command === "list") {
    const now = new Date().toISOString();
    const a = run(LIST_ACCOUNTS_SQL, true);
    if (a.status !== 0) return a.status;
    const accounts = rows(a.stdout);
    console.log(`Accounts in ${where}: ${accounts.length}`);
    for (const u of accounts) console.log(`  ${String(u.email).padEnd(36)} ${String(u.name).padEnd(20)} trips=${u.trips} ${u.grants ? `grants=${u.grants}` : ""}`);
    const i = run(LIST_INVITATIONS_SQL.replace("%NOW%", now), true);
    if (i.status !== 0) return i.status;
    const pending = rows(i.stdout);
    console.log(`Pending invitations: ${pending.length}`);
    for (const p of pending) console.log(`  ${String(p.email).padEnd(36)} ${String(p.trip_id).padEnd(16)} ${String(p.role).padEnd(9)} ${String(p.display_name).padEnd(20)} until ${p.expires_at}`);
    return 0;
  }
  if (args.command === "owner") {
    const r = run(ownerSql({ email: args.email as string, name: args.name as string }));
    if (r.status === 0) console.log(`${lower(args.email as string)} has an account with platform.admin and trips.create in ${where}. They sign in at the portal with an emailed code and make the first trip there.`);
    return r.status;
  }
  if (args.command === "grant") {
    const u = run(userIdSql(args.email as string), true);
    if (u.status !== 0) return u.status;
    const id = rows(u.stdout)[0]?.id;
    if (typeof id !== "string") {
      console.error(`${lower(args.email as string)} has no account in ${where} yet. Invite them, have them accept and sign in once, then grant.`);
      return 1;
    }
    const r = run(grantSql({ userId: id, grant: args.grant as (typeof GRANTS)[number], maxTrips: args.maxTrips }));
    if (r.status === 0) console.log(`${args.grant} granted to ${lower(args.email as string)} in ${where}.`);
    return r.status;
  }
  const h = run(tripHostnameSql(args.trip as string), true);
  if (h.status !== 0) return h.status;
  const hostname = rows(h.stdout)[0]?.hostname;
  if (typeof hostname !== "string") {
    console.error(`There is no trip "${args.trip}" in ${where}. List them with: npm run trips -- list${args.remote ? " --remote" : ""}`);
    return 1;
  }
  const token = newToken();
  const r = run(inviteSql({ tripId: args.trip as string, email: args.email as string, role: args.role as (typeof ROLES)[number], name: args.name as string, token }));
  if (r.status !== 0) return r.status;
  const local = /^(localhost|127\.0\.0\.1)$/.test(hostname) || hostname.endsWith(".localhost") || hostname.endsWith(".test");
  const link = args.remote || !local ? `https://${hostname}/invite/${token}` : `http://${hostname}:${args.port}/invite/${token}`;
  console.log(`Invitation written in ${where}: ${lower(args.email as string)} as ${args.role} "${args.name}" on trip ${args.trip}, valid ${INVITATION_DAYS} days, works once.`);
  console.log("Nothing was emailed. Give them this link (it is the only copy; the database keeps only its hash):");
  console.log(link);
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(2);
  }
}
