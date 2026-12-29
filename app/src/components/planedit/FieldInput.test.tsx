// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/plan-draft", async (orig) => ({ ...(await orig<typeof import("@/lib/plan-draft")>()), useDraft: () => ({ data: null }) }));
vi.mock("@/lib/roster", async (orig) => ({ ...(await orig<typeof import("@/lib/roster")>()), useRoster: () => [] }));
const { FieldInput } = await import("./FieldInput");

afterEach(cleanup);

/** A form holding one time field, as the plan editor's do: what it saved is what `onSave` got. */
function TimeForm({ onSave }: { onSave: (v: string) => void }) {
  const [value, setValue] = useState("");
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSave(value);
      }}
    >
      <FieldInput id="time" field={{ key: "time", control: "time", required: false } as never} value={value} onChange={setValue} />
    </form>
  );
}

describe("the plan editor's time box", () => {
  it("saves 1830 typed and sent with Enter as 18:30", () => {
    const onSave = vi.fn();
    render(<TimeForm onSave={onSave} />);
    const box = screen.getByRole("textbox");
    fireEvent.change(box, { target: { value: "1830" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(onSave).toHaveBeenCalledWith("18:30");
    expect(box).toHaveProperty("value", "18:30");
  });

  it("tidies 6pm on leaving the box, and leaves a word as typed", () => {
    render(<TimeForm onSave={() => {}} />);
    const box = screen.getByRole("textbox");
    fireEvent.change(box, { target: { value: "6pm" } });
    fireEvent.blur(box);
    expect(box).toHaveProperty("value", "18:00");
    fireEvent.change(box, { target: { value: "evening" } });
    fireEvent.blur(box);
    expect(box).toHaveProperty("value", "evening");
  });
});
