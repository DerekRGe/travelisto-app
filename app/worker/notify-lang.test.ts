/**
 * The language a person is written to in, in a trip that offers English alone (the fixture trip): the account's language is not
 * the answer there, and is not read (a cron tick's budget on the shared database, worker/d1-budget.ts). The trip that offers
 * Spanish is in worker/notify.test.ts.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { saveAccountLang, userByEmail } from "./accounts";
import { d1Usage, metered } from "./d1-budget";
import { accountLangMatters, langFor } from "./notify";
import { sendCost } from "./notify-triggers";
import { asPersonId } from "./people";
import { createHarness, type Harness } from "./test-harness";

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(async () => {
  await h?.dispose();
});

describe("langFor in a trip that offers English alone", () => {
  it("is English whatever the account says, without a query on the shared database; a send costs the tick one", async () => {
    const casey = (await userByEmail(h.env, "casey@example.com"))!.id;
    await saveAccountLang(h.env, casey, "es-MX");
    try {
      const tick = metered(h.env);
      const before = d1Usage(tick)!.used;
      expect(await h.inTrip(() => langFor(tick, asPersonId(casey), null))).toBe("en");
      expect(d1Usage(tick)!.used).toBe(before);
      expect(await h.inTrip(async () => [accountLangMatters(), sendCost()])).toEqual([false, 1]);
      // The trip's own choice is the answer as it stands.
      expect(await h.inTrip(() => langFor(tick, asPersonId(casey), "es-MX"))).toBe("es-MX");
    } finally {
      await h.env.DB.prepare("DELETE FROM account_prefs WHERE user_id=?").bind(casey).run();
    }
  });
});
