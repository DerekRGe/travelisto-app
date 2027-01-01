/**
 * Test helper (not a test): an older app's database as `wrangler d1 export` writes it, made here from invented rows. The engine's
 * own migration files up to a chosen level make the schema (the older apps' first 48 files are this engine's first 48), the rows
 * name people by display name and address as the older apps stored them, and the dump has D1's bookkeeping table.
 */
import { DatabaseSync } from "node:sqlite";
import { tripMigrations } from "./database";

export interface OldDumpOptions {
  /** The last migration of the dump's level (default: the 48th). */
  upTo?: string;
  /** Write the language- and currency-named columns of the original set. */
  original?: boolean;
  /** An extra table the engine has no home for, with one row. */
  strangeTable?: boolean;
}

export const OLD_LEVEL = "0048_booking_due_on.sql";

const T = "2026-11-03T00:00:00Z";
const SEED = [
  "INSERT INTO votes (target_id,user,value,updated_at) VALUES ('item-1','Alex',1,'" + T + "'),('item-1','Blair',-1,'" + T + "'),('item-2','Dana',1,'" + T + "')",
  "INSERT INTO expenses (id,paid_by,amount,currency,description,category,date,split,created_by,created_at,shares,amount_local) VALUES ('ex-1','Alex',50,'XXX','Lunch','food','2027-02-10','[\"Alex\",\"Blair\"]','Alex','" + T + "','{\"Alex\":30,\"Blair\":20}',50)",
  "INSERT INTO booking_reports (id,target_id,user,created_at,travelers,paid_by,cost,cost_local) VALUES ('br-1','item-1','Blair','" + T + "','Alex, Blair','Alex',100,100)",
  "INSERT INTO journal_posts (id,author,author_email,trip_date,body,created_at,item_name_local) VALUES ('j-1','Alex','alex@example.test','2027-02-10','A post','" + T + "','x')",
  "INSERT INTO journal_photos (id,post_id,r2_key,content_type,size,created_at,added_by,added_by_email) VALUES ('ph-1','j-1','journal/j-1/ph-1','image/webp',10,'" + T + "','Alex','alex@example.test')",
  "INSERT INTO attachments (id,target_id,user,filename,content_type,size,r2_key,created_at) VALUES ('at-1','item-1','Alex','ticket.pdf','application/pdf',10,'uploads/item-1/at-1-ticket.pdf','" + T + "')",
  "INSERT INTO push_subscriptions (endpoint,email,p256dh,auth,created_at) VALUES ('https://push.example.test/1','alex@example.test','k','a','" + T + "')",
  "INSERT INTO family_members (id,email,name,status,added_by,added_by_email,created_at,updated_at) VALUES ('fm-1','dana@example.test','Dana','active','Alex','alex@example.test','" + T + "','" + T + "')",
  "INSERT INTO notify_prefs (email,kind,enabled,channel,updated_at) VALUES ('alex@example.test','all',1,'auto','" + T + "')",
  "INSERT INTO notify_pending (email,kind,dedupe,title,body,url,created_at) VALUES ('alex@example.test','booking','d-1','A title','A body','/','" + T + "')",
  "INSERT INTO notify_journal_pending (post_id,author,trip_date,created_at) VALUES ('j-1','Alex','2027-02-10','" + T + "')",
  "INSERT INTO user_prefs (email,lang,updated_at) VALUES ('dana@example.test','es-MX','" + T + "')",
  "INSERT INTO fx_rates (date,rate_date,aud,usd,cad,source,fetched_at) VALUES ('2027-02-10','2027-02-10',4.5,7,5.25,'test','" + T + "')",
  "INSERT INTO link_previews (url,ok,fetched_at) VALUES ('https://example.test/',1,'" + T + "')",
  "INSERT INTO meta (key,value,updated_at) VALUES ('k','v','" + T + "')",
  "INSERT INTO stop_edits (id,date,action,set_by,set_at,title_local) VALUES ('se-1','2027-02-10','add','Blair','" + T + "','x')",
];

/** The tables a dump contains, in the order the exporter wrote them. */
export function oldDump(opts: OldDumpOptions = {}): string {
  const upTo = opts.upTo ?? OLD_LEVEL;
  const db = new DatabaseSync(":memory:");
  const applied: string[] = [];
  for (const m of tripMigrations()) {
    if (m.name > upTo) break;
    db.exec(m.sql);
    applied.push(m.name);
  }
  for (const s of SEED) {
    try {
      db.exec(s);
    } catch {
      /* a column that does not exist at an older level: that row is left out */
    }
  }
  db.exec("CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)");
  for (const n of applied) db.prepare("INSERT INTO d1_migrations (name) VALUES (?)").run(n);
  db.exec("CREATE TABLE _cf_KV (key TEXT PRIMARY KEY, value BLOB) WITHOUT ROWID; INSERT INTO _cf_KV VALUES ('x', X'00')");
  if (opts.strangeTable) db.exec("CREATE TABLE legacy_notes (id TEXT PRIMARY KEY, body TEXT); INSERT INTO legacy_notes VALUES ('n1','a note')");
  if (opts.original) {
    for (const [t, from, to] of [
      ["expenses", "amount_local", "amount_cny"],
      ["booking_reports", "cost_local", "cost_cny"],
      ["booking_refunds", "amount_local", "amount_cny"],
      ["journal_posts", "item_name_local", "item_name_zh"],
      ["journal_post_items", "item_name_local", "item_name_zh"],
      ["stop_edits", "title_local", "title_zh"],
    ]) {
      try {
        db.exec(`ALTER TABLE ${t} RENAME COLUMN ${from} TO ${to}`);
      } catch {
        /* the table or column is not there at this level */
      }
    }
  }
  let out = "PRAGMA defer_foreign_keys=TRUE;\n";
  const objs = db.prepare("SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY rowid").all() as { type: string; name: string; sql: string }[];
  for (const o of objs.filter((x) => x.type === "table")) {
    out += `${o.sql};\n`;
    const cols = (db.prepare("SELECT name FROM pragma_table_info(?)").all(o.name) as { name: string }[]).map((c) => c.name);
    for (const r of db.prepare(`SELECT ${cols.map((c, i) => `quote("${c}") AS c${i}`).join(",")} FROM "${o.name}"`).all() as Record<string, string>[])
      out += `INSERT INTO "${o.name}" VALUES(${cols.map((_, i) => r[`c${i}`].replaceAll("\n", "'||char(10)||'")).join(",")});\n`;
  }
  for (const o of objs.filter((x) => x.type !== "table")) out += `${o.sql};\n`;
  return out;
}
