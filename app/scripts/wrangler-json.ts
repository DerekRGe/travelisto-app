/**
 * The JSON that `wrangler d1 execute --json` prints. Against the deployed database wrangler writes progress lines
 * ("├ Checking if file needs uploading", …) to the same stream before the result, so the result is parsed from the
 * first line that opens the JSON array, not from the start of the output.
 */
export function wranglerRows(stdout: string): Record<string, unknown>[] {
  const lines = stdout.split("\n");
  const start = lines.findIndex((l) => l.startsWith("["));
  if (start < 0) throw new Error("wrangler printed no JSON result. Its output began: " + stdout.slice(0, 200));
  return (JSON.parse(lines.slice(start).join("\n")) as { results?: Record<string, unknown>[] }[])[0]?.results ?? [];
}
