/** Roadmap G.9: where no assistant runs, the app uses `byHand` instead of every sentence that promises the assistant's work. */
import { describe, expect, it } from "vitest";
import { installFixtureSettings } from "@/test/trip-settings";
import { CATALOGS } from "./index";

installFixtureSettings();

/** A sentence that takes the assistant's name, and what is said in its place where there is none. */
const PAIRS: Record<string, string> = {
  "collab.waits.idea": "waits.idea",
  "collab.waits.ideaBody": "waits.ideaBody",
  "collab.waits.passed": "waits.passed",
  "collab.waits.booking": "waits.booking",
  "collab.waits.cancelled": "waits.cancelled",
  "collab.waits.email": "waits.email",
  "collab.reachesPlan": "reachesPlan",
  "collab.composer.addedScheduled": "said only while a schedule runs (assistantRuns); `addedManual` is said instead",
  "collab.card.nextRun": "said only while a schedule runs",
  "collab.card.nextRunAfterAnswer": "said only while a schedule runs",
  "collab.approvalsPage.steps": "approvals.steps",
  "collab.approvalsPage.noProposalsBody": "approvals.none",
  "collab.approvalsPage.noProposalsBodyOwner": "approvals.noneOwner",
  "planEdit.firstStep.profile": "firstStep",
  "settings.assistant.label": "said only where the host has an assistant: the trip's own switch for it",
  "planEdit.firstStep.waiting": "said only while an outline is on its way (kickoff_waiting), which the Worker never says there",
};

const walk = (value: unknown, path: string, visit: (path: string, value: unknown) => void): void => {
  if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) walk(v, path ? `${path}.${k}` : k, visit);
  else visit(path, value);
};

describe("the text for a host with no assistant", () => {
  it("covers every sentence that takes the assistant's name: a new one needs its pair in byHand.ts, and a line here", () => {
    const named: string[] = [];
    walk(CATALOGS.en, "", (path, v) => {
      if (typeof v === "function" && /^\(?\s*assistant\b/.test(String(v))) named.push(path);
    });
    expect(named.sort()).toEqual(Object.keys(PAIRS).sort());
  });

  it.each(Object.entries(CATALOGS))("%s has the words each pair points to", (_lang, catalog) => {
    const paths: string[] = [];
    walk(catalog.byHand, "", (path) => paths.push(path));
    // A pair is a path in byHand (it may hold a list), or a sentence saying why none is needed.
    const missing = Object.values(PAIRS).filter((to) => !to.startsWith("said only") && !paths.some((p) => p === to || p.startsWith(`${to}.`)));
    expect(missing).toEqual([]);
  });

  it.each(Object.entries(CATALOGS))("%s names no assistant and nothing that happens by itself", (_lang, catalog) => {
    const texts: string[] = [];
    walk(catalog.byHand, "", (_path, v) => texts.push(String(v)));
    expect(texts.length).toBeGreaterThan(40);
    for (const text of texts) expect(text).not.toMatch(/robotita|assistant|asistente|automatic|automátic|planning help|ayuda para planear/i);
  });
});
