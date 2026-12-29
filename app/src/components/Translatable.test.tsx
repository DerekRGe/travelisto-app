// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { t } from "@/i18n";
import { toast } from "@/lib/toast";
import { Translatable } from "./Translatable";

afterEach(() => vi.restoreAllMocks());

describe("Translatable (English reader)", () => {
  it("doesn't say to retry when the server refused to change a fact", async () => {
    const error = vi.spyOn(toast, "error");
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 422 }));
    render(<Translatable kind="comment" id="c-9" text="¿Vamos a las 14:30?" />);
    fireEvent.click(screen.getByRole("button", { name: "Translate" }));
    await screen.findByRole("button", { name: "Translate" });
    await vi.waitFor(() => expect(error).toHaveBeenCalledWith(t.common.translateRefused));
  });

  it("offers a translation of Spanish, shows it on tap, and switches back", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ text: "Shall we go to the night market?", cached: false }));
    render(<Translatable kind="comment" id="c-1" text="¿Vamos al mercado nocturno?" />);
    fireEvent.click(screen.getByRole("button", { name: "Translate" }));
    expect(await screen.findByText("Shall we go to the night market?")).toBeInTheDocument();
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ kind: "comment", id: "c-1", to: "en" });
    fireEvent.click(screen.getByRole("button", { name: "See original" }));
    expect(screen.getByText("¿Vamos al mercado nocturno?")).toBeInTheDocument();
  });

  it("offers nothing for text already in the reader's language", () => {
    render(<Translatable kind="comment" id="c-2" text="Let's take the gondola up" />);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("keeps the original when translation fails", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 503 }));
    render(<Translatable kind="backlog" id="bl-1" field="title" text="Cena en el courtyard" />);
    fireEvent.click(screen.getByRole("button", { name: "Translate" }));
    expect(await screen.findByRole("button", { name: "Translate" })).toBeEnabled();
    expect(screen.getByText("Cena en el courtyard")).toBeInTheDocument();
  });
});
