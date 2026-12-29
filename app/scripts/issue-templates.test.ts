import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import matter from "gray-matter";
import { describe, expect, it } from "vitest";

const dir = join(import.meta.dirname, "..", "..", ".github", "ISSUE_TEMPLATE");
const forms = readdirSync(dir).filter((f) => f.endsWith(".yml"));

/** A form is plain YAML; wrapping it in the delimiters gray-matter reads parses it (and throws on invalid YAML). */
const parse = (file: string) => matter(`---\n${readFileSync(join(dir, file), "utf8")}\n---\n`).data as { body?: { id?: string; type: string; validations?: unknown }[] };

describe("the issue forms (.github/ISSUE_TEMPLATE)", () => {
  it("every form is valid YAML with a body", () => {
    expect(forms.length).toBeGreaterThan(0);
    // config.yml is the template chooser's settings, not a form.
    const docs = forms.map((f) => ({ f, doc: parse(f) })).filter(({ f }) => f !== "config.yml"); // parse throws on invalid YAML
    expect(docs).not.toHaveLength(0);
    for (const { f, doc } of docs) expect(doc.body, f).toBeInstanceOf(Array);
  });

  it("the engine-bug form has the fields the upstream link prefills (worker/feedback-issue.ts upstreamUrl): version and page", () => {
    const ids = (parse("engine-bug.yml").body ?? []).map((b) => b.id);
    expect(ids).toEqual(expect.arrayContaining(["version", "page"]));
  });

  it("the engine-bug form's required fields are marked as such", () => {
    const body = parse("engine-bug.yml").body ?? [];
    expect(body.find((b) => b.id === "what-happened")?.validations).toEqual({ required: true });
  });
});
