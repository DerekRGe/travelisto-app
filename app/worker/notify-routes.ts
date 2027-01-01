/**
 * The person's own notification settings (worker/notify.ts). Everyone signed in, family members too, and only
 * ever for themselves: every query is scoped to the caller's email.
 */
import { z } from "zod";
import { KINDS_FOR_ROLE, MAX_PROMPT_DISMISSALS, NOTIFY_CHANNELS, NOTIFY_KINDS, type NotifyKind, type NotifyState, type PushSubscriptionInfo } from "../src/shared/notify";
import { now } from "./db";
import type { App } from "./env";
import { err, parse } from "./http";
import { isValidTimeZone } from "../src/shared/deadline";
import { emailConfigured, notifyTest, readPrefs, vapidFor, vapidProblems } from "./notify";
import { isPushEndpoint } from "./webpush";
import { tripData } from "./trip-context";
import { hasGrant } from "./accounts";

/** A person's devices beyond this many: the oldest is dropped (a phone that reinstalls gets a new endpoint). */
const MAX_SUBSCRIPTIONS = 10;
/** How the operator sets a server setting again (NAME stands for each one in `setup_problems`). Sent to a platform admin only. */
const SECRET_COMMAND = "npx wrangler secret put NAME";

const b64urlKey = (min: number, max: number) => z.string().regex(/^[A-Za-z0-9_-]+={0,2}$/).min(min).max(max);

const PROMPT_SQL = "SELECT enabled AS n FROM notify_prefs WHERE user_id=? AND kind='prompt'";

export function registerNotifyRoutes(app: App) {
  app.get("/notify", async (c) => {
    const uid = c.get("userId"); // the person's account id: what every notification table is keyed by
    const vapid = vapidFor(c.env);
    const [prefs, prompt, subs] = await Promise.all([
      readPrefs(c.env, uid),
      tripData().prepare(PROMPT_SQL).bind(uid).first<{ n: number }>(),
      tripData().prepare("SELECT endpoint,label,created_at,last_ok_at FROM push_subscriptions WHERE user_id=? ORDER BY created_at").bind(uid).all<PushSubscriptionInfo>(),
    ]);
    const kinds = [...KINDS_FOR_ROLE[c.get("role")]];
    // Only the kinds this person can receive (a family member's view never lists the traveler kinds).
    prefs.kinds = Object.fromEntries(Object.entries(prefs.kinds).filter(([k]) => kinds.includes(k as NotifyKind)));
    const state: NotifyState = {
      configured: Boolean(vapid),
      public_key: vapid?.publicKey ?? null,
      email_fallback: Boolean(vapid) && emailConfigured(c.env),
      kinds,
      prefs,
      subscriptions: subs.results,
      prompt_dismissals: prompt?.n ?? 0,
    };
    // Which server setting is wrong, and the command that sets it, are the operator's: only a platform admin is told
    // (roadmap D.14, O-F11). A trip owner who is not one learns from `configured: false` alone, in plain words.
    if (!vapid && (await hasGrant(c.env, uid, "platform.admin"))) {
      state.setup_problems = vapidProblems(c.env);
      state.setup_command = SECRET_COMMAND;
    }
    return c.json(state);
  });

  app.put("/notify/subscription", async (c) => {
    const [body, bad] = await parse(
      c,
      z
        .object({
          endpoint: z.string().max(1000),
          keys: z.object({ p256dh: b64urlKey(80, 100), auth: b64urlKey(16, 64) }),
          label: z.string().trim().max(60).optional(),
          /** The browser's IANA time zone, for quiet hours. */
          tz: z.string().max(64).refine(isValidTimeZone).optional(),
        })
        .strict(),
    );
    if (bad) return bad;
    if (!isPushEndpoint(body.endpoint)) return err(c, 400, "endpoint: not a known push service");
    const uid = c.get("userId");
    const t = now();
    // The same device signing in as someone else moves to them: an endpoint belongs to one person. The device proves it is the same by
    // the keys its browser made with the endpoint; knowing another person's endpoint is not enough to stop their notifications.
    const kept = await tripData().prepare(
      `INSERT INTO push_subscriptions (endpoint,user_id,p256dh,auth,label,created_at) VALUES (?,?,?,?,?,?)
       ON CONFLICT(endpoint) DO UPDATE SET user_id=excluded.user_id, p256dh=excluded.p256dh, auth=excluded.auth, label=excluded.label, failed_at=NULL, fail_count=0
         WHERE push_subscriptions.user_id=excluded.user_id OR (push_subscriptions.p256dh=excluded.p256dh AND push_subscriptions.auth=excluded.auth)`,
    )
      .bind(body.endpoint, uid, body.keys.p256dh, body.keys.auth, body.label ?? null, t)
      .run();
    if (!kept.meta.changes) return err(c, 409, "This device's notifications belong to someone else. Turn notifications off and on again in the browser.");
    if (body.tz)
      await tripData().prepare("INSERT INTO notify_zone (user_id,tz,updated_at) VALUES (?,?,?) ON CONFLICT(user_id) DO UPDATE SET tz=excluded.tz, updated_at=excluded.updated_at").bind(uid, body.tz, t).run();
    await tripData().prepare(
      `DELETE FROM push_subscriptions WHERE user_id=? AND endpoint NOT IN (SELECT endpoint FROM push_subscriptions WHERE user_id=? ORDER BY created_at DESC LIMIT ${MAX_SUBSCRIPTIONS})`,
    )
      .bind(uid, uid)
      .run();
    return c.json({ ok: true });
  });

  app.delete("/notify/subscription", async (c) => {
    const [body, bad] = await parse(c, z.object({ endpoint: z.string().max(1000) }).strict());
    if (bad) return bad;
    await tripData().prepare("DELETE FROM push_subscriptions WHERE endpoint=? AND user_id=?").bind(body.endpoint, c.get("userId")).run();
    return c.json({ ok: true });
  });

  app.put("/notify/prefs", async (c) => {
    const kindPref = z.object({ enabled: z.boolean(), channel: z.enum(NOTIFY_CHANNELS).optional() }).strict();
    const [body, bad] = await parse(c, z.object({ enabled: z.boolean().optional(), kinds: z.partialRecord(z.enum(NOTIFY_KINDS), kindPref).optional() }).strict());
    if (bad) return bad;
    const uid = c.get("userId");
    const allowed = KINDS_FOR_ROLE[c.get("role")];
    const kinds = Object.entries(body.kinds ?? {}) as [NotifyKind, z.infer<typeof kindPref>][];
    const refused = kinds.find(([k]) => !allowed.includes(k));
    if (refused) return err(c, 400, `kinds.${refused[0]}: not available to you`);
    const t = now();
    const upsert = (kind: string, enabled: boolean, channel: string) =>
      tripData().prepare(
        "INSERT INTO notify_prefs (user_id,kind,enabled,channel,updated_at) VALUES (?,?,?,?,?) ON CONFLICT(user_id,kind) DO UPDATE SET enabled=excluded.enabled, channel=excluded.channel, updated_at=excluded.updated_at",
      ).bind(uid, kind, enabled ? 1 : 0, channel, t);
    const stmts = [...(body.enabled === undefined ? [] : [upsert("all", body.enabled, "auto")]), ...kinds.map(([k, p]) => upsert(k, p.enabled, p.channel ?? "auto"))];
    if (stmts.length) await tripData().batch(stmts);
    return c.json(await readPrefs(c.env, uid));
  });

  // "Not now" on the offer to turn notifications on, kept per person so it holds on every device they use.
  // Stored beside their switches as kind 'prompt' (the count is in `enabled`); it only ever goes up.
  app.put("/notify/prompt", async (c) => {
    const [body, bad] = await parse(c, z.object({ dismissals: z.number().int().min(1).max(MAX_PROMPT_DISMISSALS) }).strict());
    if (bad) return bad;
    const uid = c.get("userId");
    await tripData().prepare(
      "INSERT INTO notify_prefs (user_id,kind,enabled,channel,updated_at) VALUES (?,'prompt',?,'auto',?) ON CONFLICT(user_id,kind) DO UPDATE SET enabled=MAX(notify_prefs.enabled, excluded.enabled), updated_at=excluded.updated_at",
    )
      .bind(uid, body.dismissals, now())
      .run();
    const row = await tripData().prepare(PROMPT_SQL).bind(uid).first<{ n: number }>();
    return c.json({ prompt_dismissals: row?.n ?? body.dismissals });
  });

  // D2: has this traveler wrapped up (or put off) a day? Their own rows only.
  app.get("/wrap-up", async (c) => {
    if (c.get("role") !== "traveler") return err(c, 403, "Travelers only");
    const { results } = await tripData().prepare("SELECT date,state FROM wrap_up_days WHERE user_id=? ORDER BY date DESC LIMIT 14").bind(c.get("userId")).all<{ date: string; state: string }>();
    return c.json({ days: results });
  });
  app.put("/wrap-up", async (c) => {
    if (c.get("role") !== "traveler") return err(c, 403, "Travelers only");
    const [body, bad] = await parse(c, z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), state: z.enum(["done", "dismissed"]).nullable() }).strict());
    if (bad) return bad;
    if (body.state === null) await tripData().prepare("DELETE FROM wrap_up_days WHERE user_id=? AND date=?").bind(c.get("userId"), body.date).run();
    else
      await tripData().prepare("INSERT INTO wrap_up_days (user_id,date,state,at) VALUES (?,?,?,?) ON CONFLICT(user_id,date) DO UPDATE SET state=excluded.state, at=excluded.at").bind(c.get("userId"), body.date, body.state, now()).run();
    return c.json({ ok: true });
  });

  app.post("/notify/test", async (c) => {
    if (!vapidFor(c.env)) return err(c, 503, "Notifications aren't set up on the server");
    return c.json({ sent: await notifyTest(c.env, c.get("email")) });
  });
}
