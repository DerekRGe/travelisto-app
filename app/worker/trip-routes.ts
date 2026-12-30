/**
 * The current trip's own routes that are not a feature of their own:
 *  - GET /api/trip/settings: the trip's settings, which the app installs once at boot (src/boot.ts).
 *  - GET and PUT /api/trip/theme (roadmap 4.2): the trip's look, which only an OWNER reads in full and changes. The change is
 *    checked with the shared theme schema (every colour, size and font an allow-listed value, contrast included) before anything
 *    is written, so nothing invalid can reach a page; the next request for any page, the manifest or an icon is served the new look.
 *  - PATCH /api/trip/settings and PUT /api/trip/languages (an OWNER): the name, dates, time zone, currency and languages.
 * Every write here goes through worker/trip-settings-change.ts, the one path a platform admin's change takes too (roadmap U.5a).
 */
import { ThemeSchema } from "../src/shared/theme";
import { z } from "zod";
import { isKnownCurrency } from "../src/shared/currencies";
import { tripCurrencies, tripSettings } from "../src/shared/trip-settings";
import type { TripLookState } from "../src/shared/portal";
import { ecbHasRate } from "./fx";
import { canAddLooks, listThemes } from "./themes";
import { assistantOf } from "../src/shared/assistants";
import { switchOnForTrip } from "./switches";
import { addTripCurrency, changeTripSettings, changeTripTheme, settingsConflict } from "./trip-settings-change";
import type { App } from "./env";
import { err, parse } from "./http";
import { log } from "./log";
import { galleryLookOf } from "./portal";
import { currentTrip } from "./trip-context";
import { tripIconState } from "./trip-icon";

const noStore = { "cache-control": "no-store" } as const;

export function registerTripRoutes(app: App) {
  // Any signed-in account, family included (worker/auth.ts): the app cannot start without them. Never cached by a
  // shared cache; the app keeps its own copy for offline starts.
  app.get("/trip/settings", (c) => c.json(tripSettings(), 200, { "cache-control": "private, no-cache" }));

  // The look, for the owner's picker: the trip's own theme, and the gallery to start from. A traveler or follower has no use for it.
  app.get("/trip/theme", async (c) => {
    if (c.get("tripRole") !== "owner") return err(c, 403, "Only an owner can see or change the trip's look");
    const trip = currentTrip();
    if (!trip) return err(c, 404, "Not found");
    const userId = c.get("userId");
    const state: TripLookState = { theme: trip.theme, looks: (await listThemes(c.env)).map((t) => galleryLookOf(t, userId)), canSave: await canAddLooks(c.env, userId), icon: tripIconState(trip) };
    return c.json(state, 200, noStore);
  });

  // The languages the trip's app is offered in (roadmap 5.14): an owner's choice among the languages that have an interface catalogue.
  app.put("/trip/languages", async (c) => {
    if (c.get("tripRole") !== "owner") return err(c, 403, "Only an owner can change the trip's languages");
    const trip = currentTrip();
    if (!trip) return err(c, 404, "Not found");
    const [body, bad] = await parse(c, z.object({ languages: z.unknown() }).strict());
    if (bad) return bad;
    const r = await changeTripSettings(c.env, trip.id, { languages: body.languages });
    if (!r.ok) {
      if (r.status === 404) return err(c, 404, "Not found");
      log.info("trip.languages_refused", {});
      return err(c, 400, "Pick at least one of the languages the app has, each once");
    }
    log.info("trip.languages_changed", { count: r.settings.languages.length });
    return c.json({ languages: r.settings.languages }, 200, noStore);
  });

  // The trip's name, short name, dates, time zone, currency and languages (roadmap U.5a): an owner's, through the same checked write
  // a platform admin's change takes (worker/trip-settings-change.ts). The answer is the whole settings record after the change.
  app.patch("/trip/settings", async (c) => {
    if (c.get("tripRole") !== "owner") return err(c, 403, "Only an owner can change the trip's settings");
    const trip = currentTrip();
    if (!trip) return err(c, 404, "Not found");
    const body: unknown = await c.req.json().catch(() => null);
    // The assistant's switch (roadmap G.11) is refused while it is not offered here: the host runs no assistant, or the feature is
    // not on for this trip yet. A value already stored is honoured either way (worker/assistant.ts tripAssistant).
    if (body && typeof body === "object" && "assistantOff" in body && (assistantOf(c.env.ASSISTANT) === null || !(await switchOnForTrip(c, "trip-assistant-choice")))) {
      log.info("trip.settings_refused", { reason: "assistant_unavailable" }, { outcome: "rejected" });
      return c.json({ error: "The assistant cannot be turned on or off for this trip here", code: "assistant_unavailable" }, 409, noStore);
    }
    const r = await changeTripSettings(c.env, trip.id, body);
    if (!r.ok) {
      if (r.status === 404) return err(c, 404, "Not found");
      log.info("trip.settings_refused", { reason: r.code === "languages" ? "languages" : r.code === "currency_locked" ? "currency_locked" : r.code === "conflict" ? "conflict" : "invalid" }, { outcome: "rejected" });
      if (r.status === 409) return c.json(settingsConflict(r), 409, noStore);
      return c.json({ error: "Those settings are not valid", code: r.code, fields: r.fields }, 400, noStore);
    }
    log.info("trip.settings_changed", { count: r.changed.length });
    return c.json(r.settings, 200, noStore);
  });

  // Add a currency to the trip (roadmap D.3): any traveler, never a follower. It is then offered to everyone on the trip. Only a
  // currency the rate source publishes can be added (its rates are stored at once, so it shows straight away); the answer is the
  // trip's list after the change. Online only: whether a rate exists is the source's to say.
  app.post("/trip/currencies", async (c) => {
    const role = c.get("tripRole");
    if (role !== "owner" && role !== "traveler") return err(c, 403, "Only a traveler can add a currency");
    const trip = currentTrip();
    if (!trip) return err(c, 404, "Not found");
    const [body, bad] = await parse(c, z.object({ code: z.unknown() }).strict());
    if (bad) return bad;
    const code = typeof body.code === "string" ? body.code.trim().toUpperCase() : body.code;
    const refuse = (status: 400 | 404 | 409 | 422 | 503, reason: "invalid" | "unknown_currency" | "too_many" | "no_rate" | "rates_unavailable", error: string) => {
      log.info("trip.currency_refused", { reason }, { outcome: "rejected" });
      return c.json({ error, code: reason }, status, noStore);
    };
    if (typeof code === "string" && tripCurrencies().includes(code)) return c.json({ currencies: tripCurrencies(), added: false }, 200, noStore);
    if (typeof code !== "string" || !/^[A-Z]{3}$/.test(code)) return refuse(400, "invalid", "A currency is three letters, such as the code on a price tag");
    if (!isKnownCurrency(code)) return refuse(400, "unknown_currency", "That is not a currency code");
    const rate = await ecbHasRate(c.env, code);
    if (rate === "unavailable") return refuse(503, "rates_unavailable", "Exchange rates cannot be checked right now");
    if (rate === "no") return refuse(422, "no_rate", "There is no daily exchange rate for that currency");
    const r = await addTripCurrency(c.env, trip.id, code);
    if (!r.ok) {
      if (r.status === 404) return err(c, 404, "Not found");
      return refuse(r.status === 409 && r.code === "too_many" ? 409 : 400, r.code === "too_many" ? "too_many" : r.code === "unknown_currency" ? "unknown_currency" : "invalid", "That currency could not be added");
    }
    if (r.added) log.info("trip.currency_added", { count: tripCurrencies(r.settings).length });
    return c.json({ currencies: tripCurrencies(r.settings), added: r.added }, r.added ? 201 : 200, noStore);
  });

  app.put("/trip/theme", async (c) => {
    if (c.get("tripRole") !== "owner") return err(c, 403, "Only an owner can see or change the trip's look");
    const trip = currentTrip();
    if (!trip) return err(c, 404, "Not found");
    const [body, bad] = await parse(c, z.object({ theme: z.unknown() }).strict());
    if (bad) return bad;
    const r = await changeTripTheme(c.env, trip.id, { theme: body.theme });
    if (!r.ok) {
      if (r.status === 404) return err(c, 404, "Not found");
      log.info("trip.theme_refused", { reason: r.code === "contrast" ? "contrast" : "invalid" }, { outcome: "rejected" });
      return c.json({ error: r.code === "contrast" ? "That look is too hard to read" : "That look has a value that is not allowed", code: r.code, fields: r.fields }, 400, noStore);
    }
    log.info("trip.theme_changed", {});
    return c.json({ theme: ThemeSchema.parse(body.theme) }, 200, noStore);
  });
}
