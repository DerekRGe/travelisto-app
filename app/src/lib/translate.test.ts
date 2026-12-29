import { describe, expect, it } from "vitest";
import { detectLang } from "./translate";

describe("detectLang", () => {
  it("tells Spanish from English in short group-chat messages", () => {
    expect(detectLang("¿Vamos al mercado nocturno después de la cena?")).toBe("es-MX");
    expect(detectLang("Me gusta más el hotel de Faraway")).toBe("es-MX");
    expect(detectLang("Let's take the gondola up, it's quicker")).toBe("en");
    expect(detectLang("I think the second hotel is better for us")).toBe("en");
  });
  it("doesn't guess on names, numbers or one-word replies", () => {
    expect(detectLang("Peking Yard")).toBeNull();
    expect(detectLang("ok")).toBeNull();
    expect(detectLang("¥350 · 14:30")).toBeNull();
    expect(detectLang("\u6155\u7530\u5cea\u957f\u57ce")).toBeNull();
  });
});
