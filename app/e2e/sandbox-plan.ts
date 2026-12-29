/**
 * What the browser journeys need from the plan that the unit tests' fixture (fixtures/trips/lisbon-porto) must not have, written into the sandbox
 * copy of the plan only (e2e/prepare.ts copies the plan to .e2e/trip/, then calls this). All of it is invented.
 *
 *   A city slept in twice   Lisbon on Tue 9 Feb and again on Fri 12 Feb, Porto between them (10 and 11), Sintra on the
 *                           last night. The Hotels page then has one group per stay ("Lisbon · night 1 · Tue 9 Feb",
 *                           "· night 2 · Fri 12 Feb"; e2e/explore-vote.spec.ts). Only the nights' hotels move; the days' stops stay.
 *   Spanish                 the trip offers English and Mexican Spanish (trip.json here, and `E2E_TRIP_OVERRIDES` for the seeded trips),
 *                           so the specs gated on `languages.includes("es-MX")` run. The interface catalogue is in the code; no plan
 *                           text is translated (no spec reads one).
 *   An open ballot          a second shortlisted restaurant in Lisbon, so "Food in Lisbon" is a ballot of two with no choice
 *                           made and a close date still ahead (e2e/ballot.spec.ts, the "Open votes" filter in explore-vote.spec.ts).
 * Each edit throws when the text it expects is not there, so a change to the fixture cannot quietly turn a journey back into a skip.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The languages the sandbox's trips are offered in. */
export const E2E_LANGUAGES = ["en", "es-MX"] as const;

function edit(file: string, change: (text: string) => string): void {
  const before = readFileSync(file, "utf8");
  const after = change(before);
  if (after === before) throw new Error(`e2e/sandbox-plan.ts: nothing to change in ${file}; the plan no longer has the text this overlay expects`);
  writeFileSync(file, after);
}

/** Replace `from` with `to` once, and throw when `from` is not there. */
const swap = (text: string, from: string | RegExp, to: string): string => {
  const out = text.replace(from, to);
  if (out === text) throw new Error(`e2e/sandbox-plan.ts: expected text not found: ${String(from)}`);
  return out;
};

export function overlaySandboxPlan(planDir: string): void {
  // Spanish.
  edit(join(planDir, "trip.json"), (t) => swap(t, `"languages": ["en"]`, `"languages": ${JSON.stringify(E2E_LANGUAGES)}`));

  // Where each night is spent: 9 Lisbon, 10-11 Porto, 12 Lisbon again, 13 Sintra (14 is the flight to Madrid).
  const nights: [date: string, from: string, to: string][] = [
    ["2027-02-10", "lx-casa-rio", "po-ribeira-apartments"],
    ["2027-02-11", "si-quinta-cottage", "po-ribeira-apartments"],
    ["2027-02-12", "si-quinta-cottage", "lx-alfama-annex"],
    ["2027-02-13", "po-ribeira-apartments", "si-quinta-cottage"],
  ];
  for (const [date, from, to] of nights) edit(join(planDir, "itinerary", "days", `${date}.md`), (t) => swap(t, `overnight: "${from}"`, `overnight: "${to}"`));

  // The hotels' dates follow the nights; the second Lisbon stay has its own hotel.
  const dates = (line: string, from: string, to: string) => swap(line, /,\d{4}-\d\d-\d\d,\d{4}-\d\d-\d\d,([^,\n]*)$/, `,${from},${to},$1`);
  edit(join(planDir, "research", "hotels", "options.csv"), (t) => {
    const lines = t.split("\n");
    const out: string[] = [];
    for (const line of lines) {
      if (line.startsWith("lx-")) out.push(dates(line, "2027-02-09", "2027-02-10"));
      else if (line.startsWith("si-")) out.push(dates(line, "2027-02-13", "2027-02-14"));
      else if (line.startsWith("po-")) out.push(dates(line, "2027-02-10", "2027-02-12"));
      else out.push(line);
    }
    const annex =
      'lx-alfama-annex,Lisbon,chosen,top-pick,apartment,Alfama Annex,,"Rua de São Miguel, Alfama, Lisboa",Alfama,,2-bedroom apartment,Bedroom 1: queen; Bedroom 2: two singles,4,,170,Guest rating 7/10,,Ground floor,Invented annex for the second Lisbon night.,Invented: no real stay,https://www.booking.com/hotel/xx/quay-annex.html,,38.7113,-9.1285,2026-11-02,,triage,2027-02-12,2027-02-13,research';
    const end = out.lastIndexOf("");
    out.splice(end === -1 ? out.length : end, 0, annex);
    return out.join("\n");
  });

  // Destinations: the route's rows follow the nights (order, arrival, departure, nights).
  edit(join(planDir, "data", "destinations.csv"), (t) =>
    t
      .split("\n")
      .map((line) => {
        if (line.startsWith("dest-lisbon,")) return swap(line, ",1,2027-02-09,2027-02-11,2,", ",1,2027-02-09,2027-02-13,2,");
        if (line.startsWith("dest-sintra,")) return swap(line, ",2,2027-02-11,2027-02-13,2,", ",3,2027-02-11,2027-02-14,1,");
        if (line.startsWith("dest-porto,")) return swap(line, ",3,2027-02-13,2027-02-14,1,", ",2,2027-02-10,2027-02-14,2,");
        return line;
      })
      .join("\n"),
  );

  // The texts that count nights, and the booking task that lists every chosen stay.
  edit(join(planDir, "trip", "overview.md"), (t) => swap(t, "Two nights in Lisbon, then Sintra (2 nights), then one night in Porto.", "Lisbon (2 nights, split by Porto), Porto (2 nights), then Sintra (1 night)."));
  edit(join(planDir, "budget", "budget.csv"), (t) =>
    swap(swap(t, "Sintra 2 nights: Quinta da Serra Cottage,Sintra,2027-02-11,440", "Sintra 1 night: Quinta da Serra Cottage,Sintra,2027-02-13,220"), "Porto 1 night: Ribeira Riverside Apartments,Porto,2027-02-13,200", "Porto 2 nights: Ribeira Riverside Apartments,Porto,2027-02-10,400"),
  );
  edit(join(planDir, "data", "prep-tasks.csv"), (t) => swap(t, "lx-casa-rio si-quinta-cottage po-ribeira-apartments", "lx-casa-rio lx-alfama-annex si-quinta-cottage po-ribeira-apartments"));

  // An open ballot: Lisbon's dinner shortlist gets a second name.
  edit(join(planDir, "data", "restaurants.csv"), (t) => {
    const row =
      'lx-alfama-bistro,shortlisted,,,research/destinations/lisbon.md,triage,38.7116,-9.1305,,"Rua dos Remédios, Alfama, Lisboa",lisbon,Alfama Bistro,local,Bistro,18-30,Fish stew; flatbread,,dinner,no,,,,,An invented bistro in Alfama; the other back-up for dinner.';
    return t.endsWith("\n") ? `${t}${row}\n` : `${t}\n${row}\n`;
  });
}
