import { afterEach, describe, expect, it, vi } from "vitest";

const shown = vi.hoisted(() => ({ messages: [] as string[], dismissed: [] as number[] }));
vi.mock("@/lib/toast", () => ({
  toast: (m: string) => shown.messages.push(m),
  dismissToast: (id: number) => shown.dismissed.push(id),
}));

import { t } from "@/i18n";
import type { PeopleApi } from "@/lib/people";
import { explainReadOnly } from "./read-only";

const me = (preview: boolean) => ({ name: "Alex", preview }) as unknown as PeopleApi["me"];

describe("explaining a read-only tap", () => {
  afterEach(() => {
    shown.messages.length = 0;
  });

  it("uses the control's own copy when offline or signed out", () => {
    explainReadOnly({ connection: "offline", me: null }, "offline copy");
    explainReadOnly({ connection: "signed-out", me: null }, "offline copy");
    expect(shown.messages).toEqual(["offline copy", "offline copy"]);
  });

  it("says family or preview instead of blaming the connection", () => {
    explainReadOnly({ connection: "online", me: null }, "offline copy");
    explainReadOnly({ connection: "online", me: me(true) }, "offline copy");
    expect(shown.messages).toEqual([t.shell.familyReadOnly, t.explore.docs.previewReadOnly]);
  });

  it("replaces the last explanation so repeated taps don't stack", () => {
    explainReadOnly({ connection: "offline", me: null }, "offline copy");
    expect(shown.dismissed.length).toBeGreaterThan(0);
  });
});
