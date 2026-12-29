/**
 * What does a pull request touch? Reads the changed file names (one per line) on stdin and prints four lines for
 * GITHUB_OUTPUT. Run by the scope step of pull-request.yml (.github/actions/pr-scope) with plain `node` (type
 * stripping) and no install, so this file imports nothing.
 *
 *   code=true|false    anything built or deployed: needs all of Verify (unit checks, the build and smoke tests)
 *   claude=true|false  anything under .claude/ (skills, hooks, settings): needs the unit checks, which read them
 *   e2e=true|false     anything under app/e2e/ (the browser tests): needs the unit checks (types and lint cover them)
 *   worker=true|false  code outside the client-only folders: needs the Worker and trip database tests as well
 *
 * `claude` and `e2e` files are not code: a pull request that changes only them runs the unit checks (types, lint and the
 * unit project, which includes the tests that read .claude/ and the e2e project's typecheck) with no build. Docs-only
 * (under docs/, or a markdown file in the repository root) needs nothing. A pull request can be several at once.
 * An empty list is everything: when in doubt, run it all.
 */
const DOCS_ONLY = /^(docs\/|[^/]+\.md$)/;
const CLAUDE = /^\.claude\//;
const E2E = /^app\/e2e\//;

// Client-side folders: a pull request whose code is all in here skips the Worker tests (decided 2026-12-04, to save
// Actions minutes). No Worker test imports or reads a file in them; workflow-gate.test.ts fails if one starts to.
export const CLIENT_ONLY = /^app\/(src\/(components|pages|app|portal)\/|src\/[A-Za-z0-9-]+[.](tsx|css)$|e2e\/)/;

export interface Scope {
  code: boolean;
  claude: boolean;
  e2e: boolean;
  worker: boolean;
}

/**
 * Both sides of a rename count (audit R1): `git diff --name-only` lists only a rename's NEW path, so code moved into docs/
 * looked docs-only. The workflow feeds `--no-renames`, which lists the old and the new path as separate lines; a
 * `git diff --name-status -M` line (`R100<TAB>old<TAB>new`, `M<TAB>path`) is also accepted here, and every path on it is
 * classified, so a caller that lists only part of a rename can never hide the other side.
 */
function pathsOf(line: string): string[] {
  const fields = line.split("\t").map((f) => f.trim());
  if (fields.length > 1 && /^[A-Z]\d*$/.test(fields[0])) fields.shift();
  return fields.filter(Boolean);
}

export function scopeOf(files: string[]): Scope {
  const names = files.flatMap(pathsOf);
  if (names.length === 0) return { code: true, claude: true, e2e: true, worker: true };
  const code = names.filter((f) => !DOCS_ONLY.test(f) && !CLAUDE.test(f) && !E2E.test(f));
  return {
    code: code.length > 0,
    claude: names.some((f) => CLAUDE.test(f)),
    e2e: names.some((f) => E2E.test(f)),
    worker: code.some((f) => !CLIENT_ONLY.test(f)),
  };
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop() ?? "\0")) {
  let input = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk: string) => {
    input += chunk;
  });
  process.stdin.on("end", () => {
    const s = scopeOf(input.split("\n"));
    console.log(`code=${s.code}\nclaude=${s.claude}\ne2e=${s.e2e}\nworker=${s.worker}`);
  });
}
