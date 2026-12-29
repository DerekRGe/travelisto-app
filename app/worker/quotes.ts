/** Price quotes. */
import { z } from "zod";
import { type PriceQuote, QUOTE_BASES } from "../src/shared/api";
import { requireKnownTarget } from "./catalog";
import { markDirty, newId, now } from "./db";
import type { App } from "./env";
import { tripToday, fxFor } from "./fx";
import { err, httpUrl, optText, parse, targetId } from "./http";
import { enterableCurrencyField } from "../src/shared/trip-settings";
import { tripData } from "./trip-context";

const quoteBody = z.object({
  target_id: targetId,
  amount: z.number().finite().positive("amount must be > 0").max(10_000_000),
  currency: enterableCurrencyField,
  basis: z.enum(QUOTE_BASES),
  source: z.string().trim().max(200).optional(),
  url: httpUrl.optional(),
  note: optText(2000),
});

export function registerQuoteRoutes(app: App) {
  app.post("/quotes", async (c) => {
    const [d, bad] = await parse(c, quoteBody);
    if (bad) return bad;
    const unknown = await requireKnownTarget(c, d.target_id, "items");
    if (unknown) return unknown;
    const q: PriceQuote = {
      id: newId("pq"),
      target_id: d.target_id,
      user: c.get("user"),
      user_id: c.get("userId"),
      amount: d.amount,
      currency: d.currency,
      basis: d.basis,
      source: d.source || null,
      url: d.url ?? null,
      note: d.note?.trim() || null,
      created_at: now(),
      synced_at: null,
      fx: { ...(await fxFor(c.env, tripToday())), card: null },
    };
    await tripData().prepare(
      `INSERT INTO price_quotes (id,target_id,user_id,amount,currency,basis,source,url,note,created_at,synced_at,fx)
       VALUES (?,?,?,?,?,?,?,?,?,?,NULL,?)`,
    )
      .bind(q.id, q.target_id, c.get("userId"), q.amount, q.currency, q.basis, q.source, q.url, q.note, q.created_at, JSON.stringify(q.fx))
      .run();
    await markDirty(tripData());
    return c.json(q, 201);
  });

  app.delete("/quotes/:id", async (c) => {
    const id = c.req.param("id");
    const row = await tripData().prepare("SELECT user_id FROM price_quotes WHERE id=?").bind(id).first<{ user_id: string }>();
    if (!row) return err(c, 404, "Not found");
    if (row.user_id !== c.get("userId")) return err(c, 403, "Only the person who added this price can delete it");
    await tripData().prepare("DELETE FROM price_quotes WHERE id=?").bind(id).run();
    return c.json({ ok: true });
  });
}
