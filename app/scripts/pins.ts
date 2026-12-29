/**
 * The pipeline's pinned inputs (H.14, audit C11): every remote action in .github/workflows is pinned to a full commit
 * SHA with its tag in a trailing comment, and the smoke container image to a digest. Refreshed by hand in a batch;
 * Dependabot watches only app/'s npm packages for security advisories (.github/dependabot.yml, decided 2026-12-21).
 *
 *   npx tsx scripts/pins.ts            list the pins (offline)
 *   npx tsx scripts/pins.ts --check    also ask GitHub and the registry whether each tag still resolves to its pin
 *                                      (network, `gh` signed in, GETs only; run by hand, never from a test)
 *
 * To refresh: find the new tag (`gh api repos/<owner>/<repo>/releases`), resolve it to a commit
 * (`gh api repos/<owner>/<repo>/git/ref/tags/<tag>`; if the object type is `tag`, follow it with
 * `gh api repos/<owner>/<repo>/git/tags/<sha>`), put `@<sha> # <tag>` in every workflow that uses it, and re-run this
 * with --check. For the image: `docker buildx imagetools inspect <image>:<tag>` prints the index digest.
 */
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export type Pin = { file: string; line: number; kind: "action" | "image"; name: string; pinned: string; tag: string };

const ACTION = /^\s*(?:-\s+)?uses:\s*(\S+)(.*)$/;
const IMAGE = /^\s*image:\s*(\S+)(.*)$/;

/** Every remote action and container image in the given workflow texts (local `./` workflows are not pins). */
export function readPins(files: Record<string, string>): Pin[] {
  const pins: Pin[] = [];
  for (const [file, text] of Object.entries(files)) {
    text.split("\n").forEach((raw, i) => {
      const a = raw.match(ACTION);
      if (a && !a[1].startsWith("./")) {
        const [name, pinned = ""] = a[1].split("@");
        pins.push({ file, line: i + 1, kind: "action", name, pinned, tag: a[2].match(/#\s*(\S+)/)?.[1] ?? "" });
        return;
      }
      const m = raw.match(IMAGE);
      if (m) {
        const [ref, digest = ""] = m[1].split("@");
        const at = ref.lastIndexOf(":");
        pins.push({ file, line: i + 1, kind: "image", name: ref.slice(0, at), pinned: digest, tag: ref.slice(at + 1) });
      }
    });
  }
  return pins;
}

/** What is wrong with the pins as written (offline): an action without a 40-hex SHA and a tag comment, an image without a sha256 digest. */
export function pinProblems(pins: Pin[]): string[] {
  return pins.flatMap((p) => {
    const where = `${p.file}:${p.line} ${p.name}`;
    if (p.kind === "action") {
      return [...(/^[0-9a-f]{40}$/.test(p.pinned) ? [] : [`${where}: not pinned to a full commit SHA`]), ...(/^v\d+\.\d+\.\d+$/.test(p.tag) ? [] : [`${where}: no tag comment`])];
    }
    return /^sha256:[0-9a-f]{64}$/.test(p.pinned) ? [] : [`${where}:${p.tag}: no sha256 digest`];
  });
}

function sh(cmd: string, args: string[]): string {
  const r = spawnSync(cmd, args, { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} failed: ${r.stderr.trim()}`);
  return r.stdout.trim();
}

function actionTagCommit(repo: string, tag: string): string {
  const [type, sha] = sh("gh", ["api", `repos/${repo}/git/ref/tags/${tag}`, "--jq", '.object.type + " " + .object.sha']).split(" ");
  if (type !== "tag") return sha;
  return sh("gh", ["api", `repos/${repo}/git/tags/${sha}`, "--jq", ".object.sha"]);
}

function imageDigest(name: string, tag: string): string {
  const out = sh("docker", ["buildx", "imagetools", "inspect", `${name}:${tag}`]);
  return out.match(/^Digest:\s*(sha256:[0-9a-f]{64})/m)?.[1] ?? "";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = join(import.meta.dirname, "..", "..", ".github", "workflows");
  const files = Object.fromEntries(readdirSync(dir).filter((f) => f.endsWith(".yml")).map((f) => [f, readFileSync(join(dir, f), "utf8")]));
  const pins = readPins(files);
  const check = process.argv.includes("--check");
  let bad = pinProblems(pins);
  const seen = new Map<string, string>();
  for (const p of pins) {
    let verdict = "";
    if (check && !bad.some((b) => b.startsWith(`${p.file}:${p.line} `))) {
      const key = `${p.kind} ${p.name} ${p.tag}`;
      try {
        const now = seen.get(key) ?? (p.kind === "action" ? actionTagCommit(p.name.split("/").slice(0, 2).join("/"), p.tag) : imageDigest(p.name, p.tag));
        seen.set(key, now);
        verdict = now === p.pinned ? "  ok: the tag still resolves to the pin" : `  MOVED: the tag now resolves to ${now}`;
        if (now !== p.pinned) bad = [...bad, `${p.file}:${p.line} ${p.name}@${p.tag} moved`];
      } catch (e) {
        verdict = `  could not check: ${(e as Error).message}`;
        bad = [...bad, `${p.file}:${p.line} ${p.name}: ${(e as Error).message}`];
      }
    }
    console.log(`${p.file}:${p.line}  ${p.name}  ${p.tag}  ${p.pinned}${verdict}`);
  }
  for (const b of bad) console.error(b);
  process.exit(bad.length ? 1 : 0);
}
