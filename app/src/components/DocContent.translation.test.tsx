// @vitest-environment jsdom
/** F04: what the translation gate lets through, rendered through the real component. */
import { render } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { checkTranslation } from "../../scripts/i18n/trusted";
import { DocContent } from "./DocContent";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

vi.mock("@/lib/people", () => ({ usePeople: () => ({ me: null, readOnly: true, ticksFor: () => [] } satisfies PeopleData) } satisfies PeopleMock));
vi.mock("./prepare/usePrep", () => ({ isNestedTask: () => false, isTaskDone: () => false, ownText: (li: HTMLElement) => li.textContent }));

const SOURCE = '<p>Book the <a href="/hotels">hotel</a> by Friday.</p>';
const ATTACKS = [
  '<p onclick="window.__pwned=1">Reserva el <a href="/hotels">hotel</a> el viernes.</p>',
  '<p>Reserva el <a href="/hotels" onmouseover=window.__pwned=1>hotel</a> el viernes.</p>',
  '<p>Reserva el <a href="javascript:window.__pwned=1">hotel</a> el viernes.</p>',
  '<p>Reserva el <a href="/hotels">hotel</a> el viernes.<img src=x onerror="window.__pwned=1"></p>',
  '<p>Reserva el <a href="/hotels">hotel</a> el viernes.<script>window.__pwned=1</script></p>',
];

/** The gate's rule: a rejected translation means the English source renders. */
const gated = (out: string) => {
  const r = checkTranslation(SOURCE, out, true);
  return "text" in r ? r.text : SOURCE;
};

function show(html: string) {
  return render(
    <MemoryRouter>
      <DocContent html={html} tasks={false} />
    </MemoryRouter>,
  ).container;
}

describe("DocContent with translated HTML", () => {
  it.each(ATTACKS)("renders the English, no handlers or scripts, for %s", (attack) => {
    const root = show(gated(attack));
    expect(root.querySelector(".prose")?.innerHTML).toBe(SOURCE);
    for (const el of root.querySelectorAll("*")) expect(el.getAttributeNames().filter((a) => a.startsWith("on"))).toEqual([]);
    expect(root.querySelector("script, img")).toBeNull();
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
  });

  it("a valid translation keeps its link, which still navigates client-side", () => {
    const root = show(gated('<p>Reserva el <a href="/hotels">hotel</a> el viernes.</p>'));
    expect(root.querySelector('a[href="/hotels"]')).toHaveTextContent("hotel");
    expect(root).toHaveTextContent("Reserva el hotel el viernes.");
  });

  it("keeps a working task checkbox through the gate", () => {
    const src = '<ul class="contains-task-list"><li class="task-list-item" data-task-id="t-1"><input type="checkbox" disabled="">Pack layers</li></ul>';
    const r = checkTranslation(src, '<ul class="contains-task-list"><li class="task-list-item" data-task-id="t-1"><input type="checkbox" disabled="">Empaca capas</li></ul>', true) as { text: string };
    const root = render(
      <MemoryRouter>
        <DocContent html={r.text} />
      </MemoryRouter>,
    ).container;
    expect(root.querySelector("li[data-task-id=t-1] [role=checkbox]")).not.toBeNull();
    expect(root).toHaveTextContent("Empaca capas");
  });
});
