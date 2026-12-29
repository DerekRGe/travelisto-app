/**
 * The deployment-neutral check (roadmap O.17): nothing of one deployment is written into the engine.
 *
 *   npx tsx scripts/deployment-neutral.ts   list every hit as file:line, exit 1 if there is any
 *
 * A sibling of trip-neutral (that one keeps one trip out of the code; this keeps one deployment's domain, account and
 * repositories out of the code and the configuration). Rules and the allowed places: scripts/deployment-neutral.rules.ts.
 * `npm test` runs it (scripts/deployment-neutral.test.ts), so the check job fails on a hit.
 */
import { pathToFileURL } from "node:url";
import { formatHits, REPO_ROOT, scan, scannedFiles } from "./trip-neutral";
import { DEPLOYMENT_ALLOW, DEPLOYMENT_SKIP, deploymentRules } from "./deployment-neutral.rules";

/** Scan the files the trip-neutral check reads, less this check's own, against the deployment rules. */
export function scanDeployment(
  root: string = REPO_ROOT,
  env: NodeJS.ProcessEnv = process.env,
  files: string[] = scannedFiles(root).filter((f) => !DEPLOYMENT_SKIP.includes(f)),
) {
  return scan(root, files, deploymentRules(env), DEPLOYMENT_ALLOW);
}

export function formatDeploymentHits(hits: ReturnType<typeof scanDeployment>): string {
  return formatHits(hits)
    .replace("trip-specific word(s) in the engine (AGENTS.md rule 3)", "deployment-specific value(s) in the engine (roadmap O.17)")
    .replace("scripts/trip-neutral.rules.ts (ALLOW)", "scripts/deployment-neutral.rules.ts (DEPLOYMENT_ALLOW)");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const hits = scanDeployment();
  if (hits.length) console.log(formatDeploymentHits(hits));
  console.log(`deployment-neutral: ${hits.length} hit(s)`);
  if (hits.length) process.exit(1);
}
