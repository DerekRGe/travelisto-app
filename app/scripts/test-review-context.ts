/**
 * What the test review reads (roadmap V.9): the changed tests' diff, those tests at the head, and the source files they import.
 * Everything is read from git objects (`diff`, `ls-tree`, `cat-file`) as text. The pull request's code is never checked out,
 * imported or run, and no path from it touches the file system, so a symlink or a `..` leads nowhere: a symlink's entry
 * is skipped by its mode. Commit ids are validated and every git argument is passed apart, with no shell.
 * Only Node's own modules and the two pure helpers, so a workflow can run it with plain `node`.
 */
import { execFileSync } from "node:child_process";
import path from "node:path";
import { resolveSpecifier, scanImports } from "./import-scan.ts";
import { type ChangedFile, findWeakened, isTestFile } from "./test-weakened.ts";

/**
 * The one size cap: characters of diff and source together. Over it, code the change
 * touched goes as its diff, and whole files are left out and named, the least telling first: code it did not touch, then code it did, then
 * the tests themselves. The tests' diffs are never cut: when they alone are over, no model is called.
 */
export const MAX_INPUT_CHARS = 200_000;

export type Block = { label: "diff" | "test at head" | "source" | "note"; path: string; text: string };
export type Material =
  | { kind: "not-needed" }
  | { kind: "too-large"; chars: number }
  | { kind: "ok"; blocks: Block[]; chars: number; stepUp: string[]; /** Read for this change but not sent, for size: path and blob id. */ leftOut: string[]; /** For a browser journey, which reaches the app over HTTP and imports little of it: the change's app and Worker files, as path and blob id. Not sent to the model; a later push that alters one makes the review stale (V.10). */ reaches: string[] };

const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const SIGN_IN = /sign-?in|sign-?up|auth|member|invit|session|otp|account|passkey/i;
const MONEY = /money|spend|budget|currenc|(^|\/|[-_.])fx([-_.]|$)|price|cost|payment|split/i;

/** A test, or what tests are made of: their support files, mocks, journeys and runner settings. The benchmark's made-up cases are not tests. */
export function isTestPath(file: string): boolean {
  if (file.startsWith("test-review/") || file.endsWith(".md")) return false;
  return isTestFile(file) || /(^|\/)(__tests__|__fixtures__)\/|^app\/(src\/test|e2e)\/|-test-utils\.tsx?$|(^|\/)(vitest|playwright)\.config\.ts$/.test(file);
}

const TOO_BIG = Symbol("too big");

function git(repo: string, args: string[]): string {
  const env = { ...process.env };
  // A caller's own git variables (a hook's) must not point these reads at another repository.
  for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_EXTERNAL_DIFF"]) delete env[k];
  return execFileSync("git", ["-C", repo, "--no-replace-objects", "--literal-pathspecs", ...args], { encoding: "utf8", env, maxBuffer: 8 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
}

type Entry = { mode: string; oid: string };

/** Without `-l`: in a checkout that left old contents out (`filter: blob:none`), sizes would fetch every file of the tree. */
function readTree(repo: string, commit: string): Map<string, Entry> {
  const out = new Map<string, Entry>();
  for (const row of git(repo, ["ls-tree", "-r", "-z", "--full-tree", commit]).split("\0")) {
    const tab = row.indexOf("\t");
    if (tab < 0) continue;
    const [mode, type, oid] = row.slice(0, tab).split(" ");
    if (type === "blob") out.set(row.slice(tab + 1), { mode, oid });
  }
  return out;
}

/** A regular file: not a symlink (120000) or a submodule. */
const isRegular = (e: Entry | undefined): e is Entry => e !== undefined && (e.mode === "100644" || e.mode === "100755");

type Change = { status: "added" | "modified" | "removed" | "renamed"; file: string; previous?: string };

function readChanges(repo: string, from: string, to: string): Change[] {
  const fields = git(repo, ["diff", "--no-ext-diff", "-M", "--name-status", "-z", from, to]).split("\0");
  const out: Change[] = [];
  for (let i = 0; i + 1 < fields.length; ) {
    const code = fields[i++];
    if (code.startsWith("R") || code.startsWith("C")) {
      const previous = fields[i++];
      out.push({ status: "renamed", previous, file: fields[i++] });
    } else out.push({ status: code === "A" ? "added" : code === "D" ? "removed" : "modified", file: fields[i++] });
  }
  return out;
}

/** The specifiers a test's text reaches for: its imports, and the modules it replaces with `vi.mock`. */
function specifiers(source: string): string[] {
  const { static: stat, dynamic } = scanImports(source);
  const mocked = [...source.matchAll(/\bvi\.(?:doMock|mock|importActual)(?:<[^>]*>)?\(\s*["']([^"']+)["']/g)].map((m) => m[1]);
  return [...new Set([...stat, ...dynamic, ...mocked])];
}

/** The repository files a test imports, among those in `tree`. `@/x` is app/src/x. */
export function importsOf(file: string, source: string, tree: ReadonlyMap<string, unknown>): string[] {
  const found = new Set<string>();
  for (const spec of specifiers(source)) {
    let relative = spec;
    if (spec.startsWith("@/")) {
      relative = path.posix.relative(path.posix.dirname(file), `app/src/${spec.slice(2)}`);
      if (!relative.startsWith(".")) relative = `./${relative}`;
    }
    const hit = resolveSpecifier(file, relative, (f) => tree.has(f));
    if (hit) found.add(hit);
  }
  // `money.test.ts` also tests the `money.ts` beside it, whatever it imports.
  const sibling = file.replace(/\.(test|spec)(\.[cm]?[jt]sx?)$/, "$2");
  if (sibling !== file && tree.has(sibling)) found.add(sibling);
  return [...found];
}

/** Kept free for the notes when files are left out. */
const noteRoom = (cap: number): number => Math.min(6_000, cap / 10);
const leftOutNote = (files: string[]): string => {
  const named = files.slice(0, 40).map((f) => f.slice(0, f.lastIndexOf(" ")).slice(0, 120));
  return `These files were not sent whole (a changed one may be above as its diff), because the change is large. Do not report what only they could answer.\n${named.join("\n")}${files.length > named.length ? `\nand ${files.length - named.length} more` : ""}`;
};

export function gather(repo: string, base: string, head: string, cap = MAX_INPUT_CHARS): Material {
  for (const id of [base, head]) {
    if (!SHA.test(id)) throw new Error("base and head must be full commit ids (40 or 64 hex characters)");
    if (git(repo, ["cat-file", "-t", id]).trim() !== "commit") throw new Error(`${id} is not a commit in ${repo}`);
  }
  const from = git(repo, ["merge-base", base, head]).trim();
  const changes = readChanges(repo, from, head);
  const tests = changes.filter((c) => isTestPath(c.file) || (c.previous !== undefined && isTestPath(c.previous)));
  if (tests.length === 0) return { kind: "not-needed" };

  const headTree = readTree(repo, head);
  const baseTree = readTree(repo, from);
  const blocks: Block[] = [];
  let chars = 0;
  const add = (label: Block["label"], file: string, text: string): void => {
    chars += text.length;
    if (chars > cap) throw TOO_BIG;
    blocks.push({ label, path: file, text });
  };
  /** A note is a help, never a reason to refuse: `leftOut` and `stepUp` hold what it says. */
  const addNote = (file: string, text: string): void => {
    if (chars + text.length <= cap) add("note", file, text);
  };
  const sizeOf = (entry: Entry): number => Number(git(repo, ["cat-file", "-s", entry.oid]));
  const checkSize = (entry: Entry): void => {
    // The size is checked before the read, so a huge file is never loaded. A UTF-8 character is at most 4 bytes.
    const size = sizeOf(entry);
    if (size > cap * 4) {
      chars += size;
      throw TOO_BIG;
    }
  };
  const read = (entry: Entry): string => {
    checkSize(entry);
    return git(repo, ["cat-file", "blob", entry.oid]);
  };

  try {
    const changedFiles: ChangedFile[] = [];
    const sources = new Set<string>();
    const shown = new Set<string>();
    const whole: { label: "test at head" | "source"; file: string; text: string; oid: string; rank: number }[] = [];
    let core = false;
    for (const c of tests) {
      const now = c.status === "removed" ? undefined : headTree.get(c.file);
      const before = c.status === "added" ? undefined : baseTree.get(c.previous ?? c.file);
      if ((now && !isRegular(now)) || (before && !isRegular(before))) {
        add("note", c.file, "A symlink or submodule, not read.");
        continue;
      }
      // Before the diff, which git would otherwise work out for a file of any size.
      if (now) checkSize(now);
      if (before) checkSize(before);
      // --text: a NUL byte in a test would otherwise hide its whole diff behind "Binary files differ".
      const diff = git(repo, ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--text", "-M", "-U10", from, head, "--", ...(c.previous ? [c.previous] : []), c.file]);
      add("diff", c.file, diff);
      const hunks = diff.indexOf("\n@@");
      changedFiles.push({ filename: c.file, status: c.status, previous_filename: c.previous, patch: hunks < 0 ? "" : diff.slice(hunks + 1) });
      shown.add(c.file);

      const headText = now ? read(now) : "";
      const baseText = before ? read(before) : "";
      // An added file is whole in its diff already.
      if (now && c.status !== "added") whole.push({ label: "test at head", file: c.file, text: headText, oid: now.oid, rank: 0 });
      if (c.file.startsWith("app/e2e/") && /@core\b/.test(`${headText}\n${baseText}`)) core = true;
      // The old imports too: an assertion that was dropped may have been the only use of a module.
      for (const text of [headText, baseText]) for (const s of importsOf(c.file, text, headTree)) sources.add(s);
    }
    const tooBig: string[] = [];
    const touched = new Set(changes.map((c) => c.file));
    for (const file of [...sources].sort()) {
      const entry = headTree.get(file);
      if (shown.has(file) || !isRegular(entry)) continue;
      if (sizeOf(entry) > cap * 4) tooBig.push(`${file} ${entry.oid}`);
      else whole.push({ label: "source", file, text: read(entry), oid: entry.oid, rank: touched.has(file) ? 1 : 2 });
    }
    // Everything, in the order it was found, when it fits. Else the most telling first, small before large, as many as fit.
    const leftOut = [...tooBig];
    const fits = tooBig.length === 0 && whole.reduce((n, w) => n + w.text.length, chars) <= cap;
    if (!fits) {
      for (const w of whole.filter((x) => x.rank === 1)) {
        const diff = git(repo, ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--text", "-M", "-U10", from, head, "--", w.file]);
        if (chars + diff.length <= cap - noteRoom(cap)) add("diff", w.file, diff);
      }
    }
    const room = cap - chars - noteRoom(cap);
    let taken = 0;
    const kept = new Set(fits ? whole : [...whole].sort((x, y) => x.rank - y.rank || x.text.length - y.text.length).filter((w) => taken + w.text.length <= room && ((taken += w.text.length), true)));
    for (const w of whole) {
      if (kept.has(w)) add(w.label, w.file, w.text);
      else leftOut.push(`${w.file} ${w.oid}`);
    }
    if (leftOut.length) addNote("(left out for size)", leftOutNote(leftOut));

    const paths = changes.flatMap((c) => (c.previous ? [c.previous, c.file] : [c.file]));
    const weakened = findWeakened(changedFiles);
    const stepUp = [
      ...(core ? ["touches an @core journey"] : []),
      ...(paths.some((p) => SIGN_IN.test(p)) ? ["touches sign-in or membership"] : []),
      ...(paths.some((p) => MONEY.test(p)) ? ["touches money"] : []),
      ...(weakened.length ? ["weakens a test"] : []),
    ];
    if (weakened.length) addNote("(automated count)", weakened.map((w) => `${w.file}: ${w.reasons.join("; ")}`).join("\n"));
    const journey = tests.some((c) => /^app\/e2e\//.test(c.file) || (c.previous !== undefined && /^app\/e2e\//.test(c.previous)));
    const reaches = journey ? [...new Set(paths)].filter((p) => /^app\/(src|worker|migrations)\//.test(p) && !isTestPath(p)).sort().map((p) => `${p} ${headTree.get(p)?.oid ?? "removed"}`) : [];
    return { kind: "ok", blocks, chars, stepUp, leftOut, reaches };
  } catch (error) {
    if (error === TOO_BIG) return { kind: "too-large", chars };
    if ((error as NodeJS.ErrnoException).code === "ENOBUFS") return { kind: "too-large", chars };
    throw error;
  }
}
