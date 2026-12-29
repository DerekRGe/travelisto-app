/** What a person typed into the amount field, as cents. */
export function parseMoney(typed: string): number | null {
  const value = Number(typed.replace(/,/g, "").trim());
  return typed.trim() && Number.isFinite(value) ? Math.round(value * 100) : null;
}
