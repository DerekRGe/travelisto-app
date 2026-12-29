/** Text matching shared by the search palette and the journal's item picker. */
export const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/['’]/g, "");

export function score(query: string[], title: string, rest: string): number {
  const tn = norm(title);
  const hay = tn + " " + norm(rest);
  if (!query.every((q) => hay.includes(q))) return 0;
  const q = query.join(" ");
  if (tn === q) return 100;
  if (tn.startsWith(q)) return 80;
  if (tn.split(/\s+/).some((w) => w.startsWith(query[0]))) return 60;
  if (tn.includes(q)) return 50;
  return 20;
}
