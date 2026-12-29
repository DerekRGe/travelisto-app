import { describe, expect, it } from "vitest";
import { apiBase } from "./transcript";

const OFFICIAL = "https://api.supadata.ai/v1";
describe("the API base a transcript key is sent to", () => {
  it("is the vendor's own when not overridden, or when overridden with the vendor's host", () => {
    expect(apiBase("SUPADATA_API_BASE", undefined, OFFICIAL)).toBe(OFFICIAL);
    expect(apiBase("SUPADATA_API_BASE", "", OFFICIAL)).toBe(OFFICIAL);
    expect(apiBase("SUPADATA_API_BASE", "https://api.supadata.ai/v1", OFFICIAL)).toBe(OFFICIAL);
  });
  it("allows a local test double", () => {
    expect(apiBase("SUPADATA_API_BASE", "http://127.0.0.1:8787/v1", OFFICIAL)).toBe("http://127.0.0.1:8787/v1");
    expect(apiBase("SUPADATA_API_BASE", "http://localhost:9/v1/", OFFICIAL)).toBe("http://localhost:9/v1");
  });
  it("refuses any other host, with a clear error", () => {
    for (const bad of ["https://evil.example/v1", "http://api.supadata.ai/v1", "https://127.0.0.1/v1", "http://127.0.0.1.evil.example/v1", "https://api.supadata.ai.evil.example/v1", "not a url"]) {
      expect(() => apiBase("SUPADATA_API_BASE", bad, OFFICIAL), bad).toThrow(/SUPADATA_API_BASE/);
    }
  });
});
