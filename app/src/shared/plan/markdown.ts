/**
 * The markdown renderer on its own: pure (no files, no network, no Node modules), so the plan builder and the edit
 * screen's preview use the same code. The builder's output must stay byte-identical (scripts/plan-folder.test.ts).
 */
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkRehype from "remark-rehype";
import rehypeSanitize, { defaultSchema, type Options as SanitizeOptions } from "rehype-sanitize";
import rehypeSlug from "rehype-slug";
import rehypeStringify from "rehype-stringify";
import type { Root, Element, ElementContent } from "hast";
import type { Page } from "../schema";

// Paths without node:path (this runs in the Worker too): the same results as path.posix for the cases a repo link has.
export const dirname = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : ".");
function joinNormalize(a: string, b: string): string {
  const out: string[] = [];
  for (const part of `${a}/${b}`.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === ".." && out.length && out[out.length - 1] !== "..") out.pop();
    else out.push(part);
  }
  const joined = out.join("/") || ".";
  return b.endsWith("/") && joined !== "." ? `${joined}/` : joined;
}
export const basename = (p: string, ext: string) => {
  const last = p.slice(p.lastIndexOf("/") + 1);
  return last.endsWith(ext) ? last.slice(0, -ext.length) : last;
};

// ---------------------------------------------------------------- markdown
/** What one build carries around: its problems, and where each plan path is served (so links between pages can be rewritten). */
export interface State {
  errors: string[];
  pathToSlug: Map<string, string>;
}

function textOf(n: ElementContent | Root): string {
  if (n.type === "text") return n.value;
  if ("children" in n) return (n.children as ElementContent[]).map(textOf).join("");
  return "";
}

/** Links repo paths (in code spans or .md links) to their page; tags tasks; collects headings. */
function rehypeRepo(ctx: { file: string; slug: string; headings: Page["headings"]; tasks: Page["tasks"]; taskIds: string[] }, st: State) {
  return () => (tree: Root) => {
    const visit = (node: Root | Element, parent?: Element | Root, index?: number) => {
      if (node.type === "element") {
        const el = node;
        if (/^h[1-4]$/.test(el.tagName) && el.properties?.id) {
          ctx.headings.push({ id: String(el.properties.id), text: textOf(el), depth: Number(el.tagName[1]) });
        }
        if (el.tagName === "li" && String(el.properties?.className ?? "").includes("task-list-item")) {
          const text = textOf(el).trim();
          const id = ctx.taskIds.shift();
          if (!id) {
            st.errors.push(`${ctx.file}: checklist item is missing a stable <!-- task-id:... --> marker`);
            return;
          }
          const input = el.children.find((c): c is Element => c.type === "element" && c.tagName === "input");
          const done = !!input?.properties?.checked;
          el.properties = { ...el.properties, dataTaskId: id };
          ctx.tasks.push({ id, text, done });
        }
        if (el.tagName === "a" && typeof el.properties?.href === "string") {
          const href = el.properties.href;
          if (/^https?:/.test(href)) {
            el.properties.target = "_blank";
            el.properties.rel = ["noopener", "noreferrer"];
          } else if (href.endsWith(".md") || href.includes(".md#")) {
            const [p, hash] = href.split("#");
            const target = joinNormalize(dirname(ctx.file), p);
            const s = st.pathToSlug.get(target) ?? st.pathToSlug.get(p);
            if (s) el.properties.href = `/${s}${hash ? `#${hash}` : ""}`;
          }
        }
        if (el.tagName === "code" && parent && parent.type === "element" && parent.tagName !== "pre" && index !== undefined) {
          const t = textOf(el).replace(/[`'"]/g, "");
          const s = st.pathToSlug.get(t) ?? st.pathToSlug.get(t.replace(/\/$/, "") + "/README.md");
          if (s && parent.tagName !== "a") {
            parent.children[index] = {
              type: "element",
              tagName: "a",
              properties: { href: `/${s}`, className: ["doc-link"] },
              children: [el],
            };
            return;
          }
        }
      }
      if ("children" in node) {
        node.children.forEach((c, i) => {
          if (c.type === "element") visit(c, node, i);
        });
      }
    };
    visit(tree);
  };
}

/**
 * What the page may carry once the markdown is HTML (audit SEC-05): the standard GitHub-style allow-list, which already keeps
 * task checkboxes, footnotes and `language-` classes, with two changes. Link and image addresses may only be http, https,
 * mailto (links) or relative, so `javascript:` and `data:` lose their address. And no `user-content-` prefix on ids: the
 * heading ids and the links to them are made after this step (rehype-slug) and by plan authors, so they stay plain.
 * The repo plugin and rehype-slug run after this step, so what they add is not filtered.
 */
export const sanitizeSchema: SanitizeOptions = {
  ...defaultSchema,
  clobberPrefix: "",
  protocols: { ...defaultSchema.protocols, href: ["http", "https", "mailto"], src: ["http", "https"], cite: ["http", "https"] },
};

/** The sanitizer compares schemes case-sensitively, but browsers do not: lower-case only the scheme part of an address first. */
function rehypeLowerSchemes() {
  return (tree: Root) => {
    const visit = (node: Root | Element) => {
      if (node.type === "element" && node.properties) {
        for (const key of ["href", "src", "cite"]) {
          const v = node.properties[key];
          if (typeof v === "string") node.properties[key] = v.replace(/^([a-zA-Z][a-zA-Z0-9+.-]*):/, (_m, scheme: string) => `${scheme.toLowerCase()}:`);
        }
      }
      for (const c of node.children) if (c.type === "element") visit(c);
    };
    visit(tree);
  };
}

export function renderMarkdown(md: string, ctx: { file: string; slug: string }, st: State) {
  const headings: Page["headings"] = [];
  const tasks: Page["tasks"] = [];
  const taskIds = [...md.matchAll(/^\s*[-*]\s+\[[ xX]\].*?<!--\s*task-id:([^\s>]+)\s*-->\s*$/gm)].map((match) => match[1]);
  const duplicate = taskIds.find((id, index) => taskIds.indexOf(id) !== index);
  if (duplicate) st.errors.push(`${ctx.file}: duplicate checklist task id ${duplicate}`);
  const html = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkRehype)
    .use(rehypeLowerSchemes)
    .use(rehypeSanitize, sanitizeSchema)
    .use(rehypeSlug)
    .use(rehypeRepo({ ...ctx, headings, tasks, taskIds: [...taskIds] }, st))
    .use(rehypeStringify)
    .processSync(md)
    .toString();
  return { html, headings, tasks };
}
