/**
 * The test and dead-code audit (docs/development/testing.md). It reads the code, runs nothing and asks no model:
 *
 *   npx tsx scripts/test-audit.ts          every finding, exit 1 if any isn't in scripts/test-audit.allow.json
 *   npx tsx scripts/test-audit.ts --all    the allowed ones too
 *
 * `npm test` runs it (scripts/test-audit.test.ts), so the check job fails on a new finding. What it finds:
 *
 *   dead-file         a code file nothing reaches: no entry point, no test, no document names it
 *   test-only-file    a file only tests reach. Its tests keep dead code looking alive
 *   dead-export       an export nothing uses, in its own file or any other
 *   test-only-export  an export only tests use
 *   orphan-test       a test file no runner collects, so it never runs
 *   double-run-test   a test file two runners collect
 *   duplicate-test    two tests with the same body, or the same full title in one file
 *   only              a committed .only, which silently drops every other test in the file
 *   skipped-test      a test or suite skipped unconditionally: it costs nothing and proves nothing
 *   env-gated-test    a browser test that runs only when an environment variable is set: a script filed as a test, skipped in every run
 *   project-skip      a browser spec that skips by project, `isMobile` or browser: a spec runs on the phone by default, and a tag says otherwise
 *   empty-test        a test file that imports nothing from this repo and reads no file from it
 *   vague-status      a Worker test that checks a response's status against a range or "anything but 200" instead of the exact refusal
 *   conditional-expect an `expect` only some runs reach: inside an `if` (without an assertion in every branch) or `cond && expect(...)`, or in a loop over a list the test has not first shown is not empty
 *   core-route        an `@core` browser journey that rewrites the server's answer (`page.route` on `/api/*` or `content.json`), in its body, a hook or a helper, so it tests the rewrite and not the server it names
 *   untyped-mock      a `vi.mock` of `@/lib/people`, `@/lib/content` or `@/lib/items` whose factory returns an object that is not `satisfies PeopleMock` (ContentMock, ItemsMock: src/test/typed-mocks.ts), so a renamed field breaks no test
 *
 * Entry points: src/main.tsx, src/portal/main.tsx (the portal's own page, portal.html), worker/index.ts, the tool configs, and any script that package.json, the workflow,
 * a skill, a hook or a document names by path. Test support (src/test/, e2e helpers, files named test-*, *-test-utils,
 * fixtures) may be test-only.
 */
import fs from "node:fs";
import path from "node:path";
import { parse } from "@babel/parser";

export type Finding = { rule: string; where: string; detail: string };

type Node = { type: string; [k: string]: unknown };
type Import = { from: string; names: string[] | "*" };
type TestCase = { title: string; body: string; line: number };
type FileInfo = {
  rel: string;
  src: string;
  imports: Import[];
  exports: Map<string, number>;
  reexportAll: string[];
  tests: TestCase[];
  only: number[];
  skipped: { line: number; title: string }[];
  projectSkips: number[];
  envSkips: number[];
  vagueStatus: { line: number; check: string }[];
  conditionalExpects: { line: number; why: string; title: string }[];
  untypedMocks: { line: number; module: string }[];
  coreRoutes: number[];
  touchesRepo: boolean;
};

const CODE = /\.(ts|tsx)$/;
const TEST = /\.(test|spec)\.(ts|tsx)$/;
/** What each runner collects. The audit test checks these against the three config files. */
export const RUNNERS: Record<string, RegExp> = {
  vitest: /^(src\/.*\.test\.(ts|tsx)|worker\/.*\.test\.ts|scripts\/.*\.test\.ts)$/,
  e2e: /^e2e\/.*\.(test|spec)\.ts$/,
  smoke: /^scripts\/smoke\/[^/]*\.spec\.ts$/,
};
const ROOTS = ["src/main.tsx", "src/portal/main.tsx", "worker/index.ts", "vite.config.ts", "vitest.config.ts", "vitest.mutation.config.ts", "playwright.config.ts", "scripts/smoke/playwright.config.ts"];
const TEST_SUPPORT = /^(src\/test\/|e2e\/|scripts\/smoke\/fixtures\.ts$)|(^|\/)__fixtures__\/|(^|\/)test-[^/]*\.ts$|-test-utils\.ts$/;
const CODE_DIRS = ["src", "worker", "scripts", "e2e"];
/** What a skip condition reads when it skips by project (playwright.config.ts: the two projects select by tag). */
const PROJECT_CONDITION = /\bisMobile\b|\bbrowserName\b|\bproject\s*\.\s*name\b/;
export const ENV_GATE_FIX =
  "a test that runs only when an environment variable is set is skipped in every run. If it only takes screenshots or makes files, move it to a script under app/scripts/; if it tests something, let it run every time (an optional screenshot inside a test, `if (process.env.X) await page.screenshot(...)`, is fine)";
export const PROJECT_SKIP_FIX =
  "a spec with no tag runs in the phone project only, so drop the skip; tag the test `@laptop` to run it on the laptop only, or `@layout` to run it on both (playwright.config.ts, e2e/CLAUDE.md)";
export const VAGUE_STATUS_FIX =
  "a test that checks a refusal names the status: pin the exact 401, 403, 404 or 409 the route answers (`expect(res.status).toBe(403)`), because `.not.toBe(200)` or `toBeGreaterThanOrEqual(400)` also passes on a crash. A route that answers 500 has a bug to fix, not a status to pin";
/** Matchers on a status that accept more than one answer. A bound below 400 (`toBeLessThan(300)`) checks success, not a refusal. */
const VAGUE_NEGATED = new Set(["toBe", "toEqual", "toStrictEqual"]);
const VAGUE_LOWER = new Set(["toBeGreaterThan", "toBeGreaterThanOrEqual"]);
const VAGUE_UPPER = new Set(["toBeLessThan", "toBeLessThanOrEqual"]);
/** `expect(res.status).not.toBe(200)`, `.toBeGreaterThanOrEqual(400)`, `.toBeLessThan(500)` → what it checks, else null. */
function vagueStatusCheck(n: Node, src: string): string | null {
  const m = n.callee as Node;
  if (m?.type !== "MemberExpression") return null;
  const matcher = (m.property as Node).name as string;
  let obj = m.object as Node;
  const negated = obj.type === "MemberExpression" && (obj.property as Node).name === "not";
  if (negated) obj = obj.object as Node;
  if (obj.type !== "CallExpression" || (obj.callee as Node).name !== "expect") return null;
  const subject = (obj.arguments as Node[])[0];
  if (subject?.type !== "MemberExpression" || (subject.property as Node).name !== "status") return null;
  const arg = (n.arguments as Node[])[0];
  const bound = arg?.type === "NumericLiteral" ? (arg.value as number) : null;
  const vague = negated ? VAGUE_NEGATED.has(matcher) : VAGUE_LOWER.has(matcher) || (VAGUE_UPPER.has(matcher) && bound !== null && bound >= 400);
  return vague ? src.slice(n.start as number, n.end as number).replace(/\s+/g, " ").slice(0, 100) : null;
}
export const CONDITIONAL_EXPECT_FIX =
  "an assertion that only some runs reach passes when the branch is not taken. Assert the condition itself (`expect(x).toBe(true)`) and then the thing it guards; delete a branch that can never run; for a loop, first show the list is not empty (`expect(rows.length).toBeGreaterThan(0)`) or loop over a literal table";
export const UNTYPED_MOCK_FIX =
  "a fake of the people, content or items hook gets the real type, so renaming a field the app reads breaks the tests that pretend it: end the factory's object with `satisfies PeopleMock` (`ContentMock`, `ItemsMock`; `import type` from \"@/test/typed-mocks\"), and fix a field it then refuses, which the real type no longer has";
export const CORE_ROUTE_FIX =
  "a core journey tests the server it names, so it does not answer for it: make the state through the API (a real PUT, POST or plan publish) and read it back, and leave the rewriting of a reply to a journey that is not `@core` or to a unit or Worker test. A route that has to stay (a failure the server cannot be made to give, an outside address) is listed in scripts/test-audit.allow.json as `core-route:<spec>` with the reason";
/** A `page.route(...)` whose address is under `/api/` or is `content.json`: a string, a pattern or a matcher function. */
const SERVER_ROUTE = /(?:\/|\\\/)api(?:\/|\\\/)|content\.json/;
const TYPED_MOCK_MODULE = /^(?:@\/|(?:\.\.?\/)+)lib\/(people|content|items)$/;
const MOCK_TYPE = /\b(?:PeopleMock|ContentMock|ItemsMock|ModuleMock)\b|\bPartial</;
/**
 * `vi.mock("@/lib/people" | "@/lib/content" | "@/lib/items", factory)` (or `vi.doMock`) whose factory does not return an object `satisfies` one of the mock types
 * (src/test/typed-mocks.ts) or a `Partial<...>`: the module name, else null. It reads the factory's own returns (an arrow's expression body, or each `return` outside nested
 * functions), and a hook (`use…`) of the object whose arrow returns an object literal directly must `satisfies` too, because TypeScript does not check the keys of a returned literal.
 * It does not look further in: a hook with a block body is skipped, a hook that returns a variable (`() => people.value`) or a helper's result (`() => people()`) is not followed, so a value held in a variable typed
 * `Record<string, unknown>` or `any`, or an object a helper builds untyped, passes and checks nothing (type the holder `PeopleData`, the helper's return `satisfies PeopleData`).
 * A hook the object leaves out is not asked for, and a factory that builds its object in a helper is refused (write the `satisfies` at the return). Another module's mock is not looked at.
 */
function untypedMock(n: Node, src: string): string | null {
  const c = n.callee as Node;
  if (c.type !== "MemberExpression" || (c.object as Node).name !== "vi" || !["mock", "doMock"].includes((c.property as Node).name as string)) return null;
  const args = (n.arguments as Node[]) ?? [];
  const spec = args[0]?.type === "StringLiteral" ? (args[0].value as string) : null;
  const m = spec ? TYPED_MOCK_MODULE.exec(spec) : null;
  if (!m) return null;
  const factory = args[1];
  if (!factory || !/^(ArrowFunctionExpression|FunctionExpression)$/.test(factory.type)) return spec;
  const returned: Node[] = [];
  const body = factory.body as Node;
  if (body.type !== "BlockStatement") returned.push(body);
  else {
    const walk = (node: unknown) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) return node.forEach(walk);
      const x = node as Node;
      if (/^(ArrowFunctionExpression|FunctionExpression|FunctionDeclaration|ClassDeclaration)$/.test(x.type)) return;
      if (x.type === "ReturnStatement" && x.argument) returned.push(x.argument as Node);
      for (const k of Object.keys(x)) if (k !== "loc") walk(x[k]);
    };
    walk(body.body);
  }
  const typed = (e: Node) => e.type === "TSSatisfiesExpression" && MOCK_TYPE.test(src.slice((e.typeAnnotation as Node).start as number, (e.typeAnnotation as Node).end as number));
  if (!returned.length || !returned.every(typed)) return spec;
  // TypeScript does not check the keys of an object an arrow function returns, so a hook that builds its result inline checks it too: `usePeople: () => ({ ... } satisfies PeopleData)`.
  for (const r of returned) {
    const obj = r.expression as Node;
    if (obj.type !== "ObjectExpression") continue;
    for (const p of obj.properties as Node[]) {
      const v = p.type === "ObjectProperty" ? (p.value as Node) : null;
      if (!v || !/^use[A-Z]/.test(((p.key as Node).name as string) ?? "") || !/^(ArrowFunctionExpression|FunctionExpression)$/.test(v.type)) continue;
      const results = v.body && (v.body as Node).type === "BlockStatement" ? [] : [v.body as Node];
      if (results.some((e) => e.type === "ObjectExpression")) return spec;
    }
  }
  return null;
}
/** Does this subtree call `expect`? */
function hasExpect(node: unknown): boolean {
  let found = false;
  visit(node, (n) => {
    if (n.type === "CallExpression" && ((n.callee as Node).name === "expect" || ((n.callee as Node).object as Node | undefined)?.name === "expect")) found = true;
  });
  return found;
}
/** An `if` asserts either way when every branch, the last `else` included, holds an `expect`. */
function everyBranchAsserts(n: Node): boolean {
  const alt = n.alternate as Node | null;
  if (!hasExpect(n.consequent) || !alt) return false;
  return alt.type === "IfStatement" ? everyBranchAsserts(alt) : hasExpect(alt);
}
const unwrap = (n: Node | undefined): Node | undefined => (n && /^(TSAsExpression|TSSatisfiesExpression|TSNonNullExpression|ParenthesizedExpression)$/.test(n.type) ? unwrap(n.expression as Node) : n);
/** A literal, non-empty list or table: `[a, b]`, `Object.entries({ ... })`, `TABLE.entries()`, or a module-level `const` in this file holding an array or object literal. */
function literalTable(n: Node | undefined, tables: Set<string>): boolean {
  const e = unwrap(n);
  if (!e) return false;
  if (e.type === "ArrayExpression") return (e.elements as unknown[]).length > 0;
  if (e.type === "ObjectExpression") return (e.properties as unknown[]).length > 0;
  if (e.type === "Identifier") return tables.has(e.name as string);
  if (e.type !== "CallExpression") return false;
  const c = e.callee as Node;
  if (c.type !== "MemberExpression") return false;
  const obj = unwrap(c.object as Node);
  if (obj?.type === "Identifier" && obj.name === "Object") return literalTable((e.arguments as Node[])[0], tables) || unwrap((e.arguments as Node[])[0])?.type === "ObjectExpression";
  return literalTable(obj, tables); // `TABLE.entries()`
}
/**
 * The `expect`s inside a test body that some runs skip. It catches an `if` holding an `expect` unless every branch has one, a `cond && expect(...)`, and a loop
 * (`for…of`, `for (…; i < list.length; …)`, `.forEach`, `.map`) holding an `expect` over a list the test did not first show is not empty: an `expect` before the loop whose
 * argument names the list, or a literal table (a `const` of this file holding an array or object literal, or an imported or module-level name used without a call). It does not
 * follow a call into a helper, so an `if` inside a helper is not seen. An `if` whose condition names only the rows of a literal table (the parameters of an `it.each([...])`, the
 * variables of a `for…of` over a table) is left alone: it is one of the table's cases, and a case that cannot be written without the branch is the table's. An `if` whose condition reads the project, the screen size or an environment variable is left alone: a browser
 * run asserts what fits its device, and project-skip and env-gated-test own those conditions. Any other condition is flagged.
 */
const FIXTURE_ROOTS = new Set(["page", "request", "context", "browser", "frame", "this"]);
function conditionalExpects(fn: Node, tables: Set<string>, statics: Set<string>, src: string, deviceOrEnv: (condition: string) => boolean, eachParams: string[]): { line: number; why: string }[] {
  const out: { line: number; why: string }[] = [];
  const expects: { start: number; arg: string }[] = [];
  visit(fn, (n) => {
    if (n.type === "CallExpression" && (n.callee as Node).name === "expect") expects.push({ start: n.start as number, arg: src.slice(((n.arguments as Node[])[0]?.start as number) ?? 0, ((n.arguments as Node[])[0]?.end as number) ?? 0) });
  });
  const line = (n: Node) => (n.loc as { start: { line: number } }).start.line;
  // The list's root name (`await rows.all()` → `rows`, `ids.slice(1)` → `ids`): an earlier `expect` that names it has looked at it.
  const shown = (list: string, before: number) => {
    const bare = list.replace(/^\s*await\s+/, "").replace(/^Object\.(keys|values|entries)\(/, "");
    const root = /[A-Za-z_$][\w$]*/.exec(bare)?.[0];
    // An imported or module-level table (`LANGS`, `Object.keys(PLAN_SCHEMAS)`, `nav.ALL_NAV_ITEMS`) is the code's own list: no call, no per-run data.
    if (root && statics.has(root) && !/\w\s*\(/.test(bare)) return true;
    // A list read straight off a fixture (`await page.locator("a").all()`) has no variable of its own: `page` in an earlier expect proves nothing about it.
    // Only an expect on the same locator (`expect(page.locator("a")).toHaveCount(3)`) shows it is not empty.
    if (root && FIXTURE_ROOTS.has(root)) {
      const norm = (s: string) => s.replace(/\s+/g, " ");
      const key = norm(bare).replace(/\.\w+\([^()]*\)\s*$/, "");
      return key !== norm(bare) && key.includes(".") && expects.some((e) => e.start < before && norm(e.arg).includes(key));
    }
    return !root || expects.some((e) => e.start < before && new RegExp(`(?<![\\w$])${root.replace(/\$/g, "\\$")}(?![\\w$])`).test(e.arg));
  };
  const text = (n: Node) => src.slice(n.start as number, n.end as number);
  // Names that hold a row of a literal table: the parameters of `it.each([...])`, and the loop variables of a `for…of` over a table or over one of these.
  const rowNames = new Set<string>(eachParams);
  const fromTable = (condition: string) => {
    const words = condition.replace(/(["'`])(?:\\.|(?!\1).)*\1/g, "").match(/(?<![.\w$])[A-Za-z_$][\w$]*/g) ?? [];
    const names = words.filter((w) => !/^(true|false|null|undefined|typeof|in|of)$/.test(w));
    return names.length > 0 && names.every((w) => rowNames.has(w));
  };
  const walk = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return void node.forEach(walk);
    const n = node as Node;
    if (typeof n.type !== "string") return;
    let list: string | null = null;
    let table = false;
    if (n.type === "IfStatement") {
      if (hasExpect(n.consequent) || hasExpect(n.alternate)) {
        if (!everyBranchAsserts(n) && !deviceOrEnv(text(n.test as Node)) && !fromTable(text(n.test as Node))) out.push({ line: line(n), why: `\`if (${text(n.test as Node).replace(/\s+/g, " ").slice(0, 60)})\` holds an expect` });
        return; // one finding per outermost `if`
      }
    } else if (n.type === "LogicalExpression" && hasExpect(n.right) && (n.operator === "&&" || n.operator === "||")) {
      out.push({ line: line(n), why: `\`${n.operator}\` runs an expect only when its left side allows` });
      return;
    } else if (n.type === "ForOfStatement") {
      const root = /[A-Za-z_$][\w$]*/.exec(text(unwrap(n.right as Node) as Node).replace(/^\s*await\s+/, "").replace(/^Object\.(keys|values|entries)\(/, ""))?.[0];
      if (literalTable(n.right as Node, tables) || (root && rowNames.has(root))) for (const nm of bound(((n.left as Node).declarations as Node[] | undefined)?.[0]?.id as Node)) rowNames.add(nm);
      list = text(unwrap(n.right as Node) as Node);
      table = literalTable(n.right as Node, tables);
    } else if (n.type === "ForStatement" && n.test) {
      list = /([\w$.]+)\.length/.exec(text(n.test as Node))?.[1] ?? null;
      table = list !== null && tables.has(list);
    } else if (n.type === "CallExpression" && (n.callee as Node).type === "MemberExpression" && /^(forEach|map)$/.test(((n.callee as Node).property as Node).name as string) && !hasExpect((n.callee as Node).object)) {
      const obj = (n.callee as Node).object as Node;
      list = text(obj);
      table = literalTable(obj, tables);
    }
    if (list !== null && !table && hasExpect(n.body ?? n.arguments)) {
      if (!shown(list, n.start as number)) out.push({ line: line(n), why: `a loop of expects over \`${list.replace(/\s+/g, " ").slice(0, 60)}\`, which no expect before it shows is not empty` });
    }
    for (const k of Object.keys(n)) if (k !== "loc" && k !== "leadingComments" && k !== "trailingComments") walk(n[k]);
  };
  walk((fn.body as Node) ?? fn);
  return out;
}
/** Where a script may be named, which makes it an entry point (a command someone runs). */
const NAMED_IN = ["app/package.json", ".github", ".claude/skills", ".claude/hooks", ".claude/settings.json", "docs", "data/README.md", "brand/README.md", "README.md", "AGENTS.md", "CLAUDE.md", "app/src/i18n/README.md"];

function walkFiles(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name.startsWith(".")) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkFiles(p, out);
    else out.push(p);
  }
  return out;
}

function visit(node: unknown, fn: (n: Node) => void) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const n of node) visit(n, fn);
    return;
  }
  const n = node as Node;
  if (typeof n.type === "string") fn(n);
  for (const k of Object.keys(n)) if (k !== "loc" && k !== "leadingComments" && k !== "trailingComments") visit(n[k], fn);
}

const str = (n: unknown): string | null => {
  const node = n as Node | undefined;
  if (node?.type === "StringLiteral") return node.value as string;
  if (node?.type === "TemplateLiteral") return ((node.quasis as Node[]) ?? []).map((q) => (q.value as { raw: string }).raw).join("${}");
  return null;
};

/** The names a declaration binds: `a`, `{ a, b: c }`, `[a, ...rest]`. Never the names inside its type. */
function bound(id: Node | null): string[] {
  if (!id) return [];
  if (id.type === "Identifier") return [id.name as string];
  if (id.type === "ObjectPattern") return (id.properties as Node[]).flatMap((p) => bound((p.type === "RestElement" ? p.argument : p.value) as Node));
  if (id.type === "ArrayPattern") return (id.elements as (Node | null)[]).flatMap(bound);
  if (id.type === "RestElement") return bound(id.argument as Node);
  if (id.type === "AssignmentPattern") return bound(id.left as Node);
  return [];
}

/** `it`, `test.only`, `describe.skip.each` … → the base name and its modifiers. */
function callee(n: Node): { base: string; mods: string[] } | null {
  const mods: string[] = [];
  let c = n.callee as Node;
  // it.each(table)("title", fn): the title call's callee is itself a call.
  if (c?.type === "CallExpression") c = c.callee as Node;
  while (c?.type === "MemberExpression") {
    mods.unshift(((c.property as Node).name as string) ?? "");
    c = c.object as Node;
  }
  return c?.type === "Identifier" ? { base: c.name as string, mods } : null;
}

function readFile(appDir: string, rel: string): FileInfo {
  const src = fs.readFileSync(path.join(appDir, rel), "utf8");
  const ast = parse(src, { sourceType: "module", plugins: ["typescript", "jsx"], errorRecovery: true }) as unknown as Node;
  const info: FileInfo = { rel, src, imports: [], exports: new Map(), reexportAll: [], tests: [], only: [], skipped: [], projectSkips: [], envSkips: [], vagueStatus: [], conditionalExpects: [], untypedMocks: [], coreRoutes: [], touchesRepo: false };
  const line = (n: Node) => (n.loc as { start: { line: number } }).start.line;
  const suites: { title: string; end: number }[] = [];
  // Names that hold an environment variable (`const shotDir = process.env.SHOT_DIR`), so a skip on the name is seen too.
  // The same for the project: `const desktop = !isMobile`. A name counts when the line that declares it reads the thing.
  const holding = (what: RegExp) => [...src.matchAll(/\b(?:const|let)\s+(\w+)\s*=\s*([^\n;]+)/g)].filter((m) => what.test(m[2])).map((m) => m[1]);
  const names = { env: holding(/\bprocess\.env\b/), project: holding(PROJECT_CONDITION) };
  // `const phone = proj === "mobile"` after `const proj = info.project.name`: one more step.
  if (names.project.length) names.project.push(...holding(new RegExp(`\\b(?:${names.project.join("|")})\\b`)));
  const mentions = (text: string, list: string[]) => list.some((name) => new RegExp(`\\b${name}\\b`).test(text));
  const readsEnv = (text: string) => /\bprocess\.env\b/.test(text) || mentions(text, names.env);
  const readsProject = (text: string) => PROJECT_CONDITION.test(text) || mentions(text, names.project);
  const text = (node: Node) => src.slice(node.start as number, node.end as number);
  // Module-level constants that hold a literal, non-empty list: a loop over one is a table of cases.
  const tables = new Set<string>();
  const statics = new Set<string>(); // names the file imports or declares at module level
  for (const st of ((ast.program as Node).body as Node[]) ?? []) {
    if (st.type === "ImportDeclaration") for (const sp of (st.specifiers as Node[]) ?? []) statics.add(((sp.local as Node).name as string) ?? "");
    const d = (st.type === "ExportNamedDeclaration" ? (st.declaration as Node | null) : st) as Node | null;
    if (d?.type === "VariableDeclaration") for (const v of d.declarations as Node[]) for (const nm of bound(v.id as Node)) statics.add(nm);
  }
  // A `const` anywhere in the file that holds a non-empty array or object literal (`const cases = [...]`) is a table too.
  visit(ast, (n) => {
    if (n.type === "VariableDeclarator" && (n.id as Node).type === "Identifier" && literalTable(n.init as Node, new Set())) tables.add((n.id as Node).name as string);
  });

  // For `core-route`: every route on the server's own addresses, and where each test's body starts and ends (a route outside a test that is not core counts).
  const serverRoutes: { line: number; pos: number }[] = [];
  const testSpans: { start: number; end: number; core: boolean }[] = [];

  visit(ast, (n) => {
    if (n.type === "ImportDeclaration") {
      const specs = (n.specifiers as Node[]) ?? [];
      const names = specs.some((s) => s.type === "ImportNamespaceSpecifier") ? "*" : specs.map((s) => (s.type === "ImportDefaultSpecifier" ? "default" : (((s.imported as Node).name ?? (s.imported as Node).value) as string)));
      // `import "./x"` runs the module: everything in it counts as used.
      info.imports.push({ from: (n.source as Node).value as string, names: specs.length ? names : "*" });
    } else if (n.type === "ExportAllDeclaration") {
      info.reexportAll.push((n.source as Node).value as string);
      info.imports.push({ from: (n.source as Node).value as string, names: "*" });
    } else if (n.type === "ExportNamedDeclaration") {
      const names: string[] = [];
      const d = n.declaration as Node | null;
      if (d?.type === "VariableDeclaration") for (const v of d.declarations as Node[]) names.push(...bound(v.id as Node));
      else if (d?.id) names.push((d.id as Node).name as string);
      for (const s of (n.specifiers as Node[]) ?? []) names.push(((s.exported as Node).name ?? (s.exported as Node).value) as string);
      for (const name of names) info.exports.set(name, line(n));
      if (n.source) info.imports.push({ from: (n.source as Node).value as string, names: ((n.specifiers as Node[]) ?? []).map((s) => ((s.local as Node).name ?? (s.local as Node).value) as string) });
    } else if (n.type === "ExportDefaultDeclaration") {
      info.exports.set("default", line(n));
    } else if (n.type === "ImportExpression" || (n.type === "CallExpression" && (n.callee as Node).type === "Import")) {
      const from = str(n.source ?? (n.arguments as Node[])[0]);
      if (from) info.imports.push({ from, names: "*" });
    } else if (n.type === "TSImportType") {
      const from = str((n.argument as Node).literal ?? n.argument);
      if (from) info.imports.push({ from, names: "*" });
    } else if (n.type === "NewExpression" && (n.callee as Node).name === "URL") {
      const from = str((n.arguments as Node[])[0]);
      if (from?.startsWith(".")) info.imports.push({ from, names: "*" });
    }
    // A test registered only inside `if (process.env.X)` or `if (isMobile)` is the same gate, written another way.
    if (n.type === "IfStatement" && /\btest(?:\.describe)?\s*\(\s*["'`]/.test(text(n.consequent as Node))) {
      if (readsEnv(text(n.test as Node))) info.envSkips.push(line(n));
      if (readsProject(text(n.test as Node))) info.projectSkips.push(line(n));
    }
    if (n.type !== "CallExpression") return;
    const nc = n.callee as Node;
    if (nc.type === "MemberExpression" && (nc.property as Node).name === "route" && (n.arguments as Node[]).length && SERVER_ROUTE.test(text((n.arguments as Node[])[0]))) serverRoutes.push({ line: line(n), pos: n.start as number });
    const untyped = untypedMock(n, src);
    if (untyped) info.untypedMocks.push({ line: line(n), module: untyped });
    const vague = vagueStatusCheck(n, src);
    if (vague) info.vagueStatus.push({ line: line(n), check: vague });
    const c = callee(n);
    if (!c) return;
    // A test that reads the repo or runs one of its commands tests something, whatever it imports.
    if (/^(readFileSync|readdirSync|spawnSync|execSync|execFileSync|spawn|existsSync|cpSync)$/.test(c.mods.at(-1) ?? c.base)) info.touchesRepo = true;
    if (!["it", "test", "describe"].includes(c.base)) return;
    const args = (n.arguments as Node[]) ?? [];
    const title = str(args[0]);
    if (c.mods.includes("only")) info.only.push(line(n));
    // `test.skip(condition, reason)` whose condition reads the project, the screen or the browser (the condition may be a function of the fixtures).
    if (c.base === "test" && (c.mods.includes("skip") || c.mods.includes("fixme")) && args[0] && title === null && readsProject(text(args[0]))) info.projectSkips.push(line(n));
    if (c.base === "test" && (c.mods.includes("skip") || c.mods.includes("fixme")) && args[0] && title === null && readsEnv(text(args[0]))) info.envSkips.push(line(n));
    if (title === null) return;
    const fnArg = args.find((a) => a.type === "ArrowFunctionExpression" || a.type === "FunctionExpression");
    if (c.base === "test" && fnArg && !c.mods.includes("describe")) testSpans.push({ start: n.start as number, end: n.end as number, core: /@core\b/.test(src.slice(n.start as number, fnArg.start as number)) });
    // `test.skip(condition, reason)` inside a test is Playwright's conditional skip, not a dead test: it has no function.
    if (fnArg && (c.mods.includes("skip") || c.mods.includes("todo") || c.mods.includes("fixme"))) info.skipped.push({ line: line(n), title });
    const end = (n.end as number) ?? 0;
    while (suites.length && suites[suites.length - 1].end < (n.start as number)) suites.pop();
    if (c.base === "describe") suites.push({ title, end });
    else if (fnArg) {
      // `it.each([...literal rows...])("title", (a, b) => …)`: a condition on its parameters is a condition on the table.
      const each = (n.callee as Node).type === "CallExpression" && literalTable(((n.callee as Node).arguments as Node[])[0], tables);
      for (const f of conditionalExpects(fnArg, tables, statics, src, (c) => readsProject(c) || readsEnv(c) || /\bviewportSize\b/.test(c), each ? bound({ type: "ArrayPattern", elements: (fnArg.params as Node[]) } as Node) : [])) info.conditionalExpects.push({ ...f, title });
      info.tests.push({ title: [...suites.map((s) => s.title), title].join(" › "), body: src.slice(fnArg.start as number, fnArg.end as number).replace(/\s+/g, " "), line: line(n) });
    }
  });
  // A route is the test's own when it sits in the body of a test that is not core; in a core test, a hook, a helper or at the top of the file it reaches a core journey.
  if (testSpans.some((t) => t.core)) info.coreRoutes = serverRoutes.filter((r) => !testSpans.some((t) => !t.core && r.pos >= t.start && r.pos <= t.end)).map((r) => r.line);
  return info;
}

function resolver(appDir: string, known: Set<string>) {
  return (from: string, spec: string): string | null => {
    const clean = spec.replace(/[?#].*$/, "");
    let base: string;
    if (clean.startsWith("@/")) base = path.join("src", clean.slice(2));
    else if (clean.startsWith(".")) base = path.join(path.dirname(from), clean);
    else return null;
    base = path.normalize(base);
    for (const cand of [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), path.join(base, "index.tsx")]) if (known.has(cand)) return cand;
    return null;
  };
}

export function audit(appDir: string): Finding[] {
  const repo = path.resolve(appDir, "..");
  const rels = [...CODE_DIRS.flatMap((d) => walkFiles(path.join(appDir, d))), ...fs.readdirSync(appDir).map((f) => path.join(appDir, f))]
    .filter((p) => CODE.test(p) && !p.endsWith(".d.ts") && fs.statSync(p).isFile())
    .map((p) => path.relative(appDir, p).split(path.sep).join("/"));
  const known = new Set(rels);
  const files = new Map(rels.map((r) => [r, readFile(appDir, r)]));
  const resolve = resolver(appDir, known);
  const isTest = (r: string) => TEST.test(r);
  const findings: Finding[] = [];
  const add = (rule: string, where: string, detail: string) => findings.push({ rule, where, detail });

  // Scripts someone runs by name are entry points.
  const named = NAMED_IN.flatMap((p) => {
    const full = path.join(repo, p);
    if (!fs.existsSync(full)) return [];
    return fs.statSync(full).isDirectory() ? walkFiles(full).filter((f) => /\.(md|ya?ml|json|sh)$/.test(f)) : [full];
  })
    .concat(ROOTS.map((r) => path.join(appDir, r)).filter((f) => fs.existsSync(f)))
    .map((f) => fs.readFileSync(f, "utf8"))
    .join("\n");
  const roots = [...ROOTS.filter((r) => known.has(r)), ...rels.filter((r) => r.startsWith("scripts/") && !isTest(r) && named.includes(r))];

  const reach = (from: string[]) => {
    const seen = new Set<string>();
    const todo = [...from];
    while (todo.length) {
      const r = todo.pop()!;
      if (seen.has(r)) continue;
      seen.add(r);
      for (const i of files.get(r)!.imports) {
        const to = resolve(r, i.from);
        if (to && !isTest(to)) todo.push(to);
      }
    }
    return seen;
  };
  const live = reach(roots);
  const tests = rels.filter(isTest);
  const tested = reach([...tests, ...rels.filter((r) => TEST_SUPPORT.test(r))]);

  for (const r of rels) {
    if (isTest(r) || live.has(r) || TEST_SUPPORT.test(r)) continue;
    if (!tested.has(r)) add("dead-file", r, "nothing imports it, and no command or document names it");
    else add("test-only-file", r, `only tests reach it: ${tests.filter((t) => reach([t]).has(r)).slice(0, 3).join(", ")}`);
  }

  // Exports: who uses each one.
  const usedBy = new Map<string, { live: boolean; test: boolean }>();
  const mark = (file: string, name: string, byTest: boolean) => {
    const key = `${file}#${name}`;
    const u = usedBy.get(key) ?? { live: false, test: false };
    if (byTest) u.test = true;
    else u.live = true;
    usedBy.set(key, u);
  };
  for (const f of files.values()) {
    const byTest = isTest(f.rel) || !live.has(f.rel);
    for (const i of f.imports) {
      const to = resolve(f.rel, i.from);
      if (!to) continue;
      if (i.names === "*") for (const name of files.get(to)!.exports.keys()) mark(to, name, byTest);
      else for (const name of i.names) mark(to, name, byTest);
    }
  }
  for (const f of files.values()) {
    if (isTest(f.rel) || !live.has(f.rel) || roots.includes(f.rel)) continue;
    for (const [name, line] of f.exports) {
      const u = usedBy.get(`${f.rel}#${name}`);
      if (u?.live) continue;
      // Used in its own file: the `export` is spare, the code isn't dead.
      const local = name !== "default" && (f.src.match(new RegExp(`(?<![\\w$.])${name.replace(/\$/g, "\\$")}(?![\\w$])`, "g")) ?? []).length > 1;
      if (u?.test) {
        if (!local) add("test-only-export", `${f.rel}#${name}`, `line ${line}: only tests use it`);
      } else if (!local) add("dead-export", `${f.rel}#${name}`, `line ${line}: nothing uses it`);
    }
  }

  // Tests: one runner each, nothing duplicated, nothing switched off.
  const bodies = new Map<string, string>();
  for (const t of tests) {
    const f = files.get(t)!;
    const by = Object.entries(RUNNERS).filter(([, re]) => re.test(t)).map(([n]) => n);
    if (by.length === 0) add("orphan-test", t, "no runner collects it (vitest.config.ts, playwright.config.ts, scripts/smoke/playwright.config.ts)");
    if (by.length > 1) add("double-run-test", t, `collected by ${by.join(" and ")}`);
    for (const l of f.only) add("only", `${t}:${l}`, ".only drops every other test in the file");
    for (const s of f.skipped) add("skipped-test", `${t}#${s.title}`, `line ${s.line}: skipped unconditionally`);
    if (RUNNERS.e2e.test(t)) for (const l of f.projectSkips) add("project-skip", `${t}:${l}`, `skips by project: ${PROJECT_SKIP_FIX}`);
    if (RUNNERS.e2e.test(t)) for (const l of f.envSkips) add("env-gated-test", `${t}:${l}`, ENV_GATE_FIX);
    if (/^worker\//.test(t)) for (const v of f.vagueStatus) add("vague-status", `${t}:${v.line}`, `${v.check}: ${VAGUE_STATUS_FIX}`);
    if (RUNNERS.e2e.test(t) && f.coreRoutes.length) add("core-route", t, `line ${f.coreRoutes.join(", ")}: ${CORE_ROUTE_FIX}`);
    for (const u of f.untypedMocks) add("untyped-mock", `${t}:${u.line}`, `${u.module}: ${UNTYPED_MOCK_FIX}`);
    for (const x of f.conditionalExpects) add("conditional-expect", `${t}:${x.line}`, `${x.why}: ${CONDITIONAL_EXPECT_FIX}`);
    const titles = new Set<string>();
    for (const c of f.tests) {
      if (titles.has(c.title)) add("duplicate-test", `${t}#${c.title}`, `line ${c.line}: the same title twice in this file`);
      titles.add(c.title);
      if (c.body.length < 120) continue; // one-liners repeat honestly
      const first = bodies.get(c.body);
      if (first && first !== `${t}#${c.title}`) add("duplicate-test", `${t}#${c.title}`, `line ${c.line}: same body as ${first}`);
      else bodies.set(c.body, `${t}#${c.title}`);
    }
    const subjects = f.imports.map((i) => resolve(t, i.from)).filter((to) => to && !isTest(to));
    if (!subjects.length && !f.touchesRepo && RUNNERS.vitest.test(t)) add("empty-test", t, "imports nothing from this repo and reads none of its files");
  }
  return findings.sort((a, b) => a.rule.localeCompare(b.rule) || a.where.localeCompare(b.where));
}

export const key = (f: Finding) => `${f.rule}:${f.where}`;

export function loadAllowed(appDir: string): Record<string, string> {
  const file = path.join(appDir, "scripts", "test-audit.allow.json");
  return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, string>) : {};
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const appDir = path.resolve(import.meta.dirname, "..");
  const allowed = loadAllowed(appDir);
  const all = audit(appDir);
  const fresh = all.filter((f) => !(key(f) in allowed));
  const stale = Object.keys(allowed).filter((k) => !all.some((f) => key(f) === k));
  for (const f of process.argv.includes("--all") ? all : fresh) process.stdout.write(`${f.rule.padEnd(17)} ${f.where}\n${" ".repeat(18)}${f.detail}${key(f) in allowed ? `\n${" ".repeat(18)}allowed: ${allowed[key(f)]}` : ""}\n`);
  for (const k of stale) process.stdout.write(`stale allowance    ${k}\n${" ".repeat(18)}the finding is gone: remove it from scripts/test-audit.allow.json\n`);
  process.stdout.write(`${all.length} finding(s), ${fresh.length} not allowed, ${stale.length} stale allowance(s)\n`);
  process.exit(fresh.length || stale.length ? 1 : 0);
}
