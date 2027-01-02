/** How long a `Retry-After` header asks to wait, in milliseconds: seconds or an HTTP date; a minute when it says neither. */
export function retryDelay(value: string | null): number {
  const header = value?.trim() ?? "";
  if (/^\d+$/.test(header)) return Number(header) * 1_000;
  const at = Date.parse(header);
  return Number.isNaN(at) ? 60_000 : Math.max(0, at - Date.now());
}
