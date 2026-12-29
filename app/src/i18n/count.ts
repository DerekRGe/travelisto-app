/** Number words for small groups, so catalogue text never assumes how many travelers a trip has. */
const EN = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const ES = ["cero", "uno", "dos", "tres", "cuatro", "cinco", "seis", "siete", "ocho", "nueve", "diez"];

/** `3` becomes "three" (or "tres"); anything above ten stays as digits. */
export function numberWord(n: number, lang: "en" | "es-MX"): string {
  const words = lang === "en" ? EN : ES;
  return Number.isInteger(n) && n >= 0 && n < words.length ? words[n]! : String(n);
}

/** "you" / "both of you" / "all four of you": the group of `n` people spoken to. */
export function groupOfYou(n: number): string {
  if (n <= 1) return "you";
  if (n === 2) return "both of you";
  return `all ${numberWord(n, "en")} of you`;
}

/** "everyone" / "both" / "all four": the group of `n` people spoken about. */
export function groupOfThem(n: number): string {
  if (n <= 1) return "everyone";
  if (n === 2) return "both";
  return `all ${numberWord(n, "en")}`;
}

/** Spanish: "todos" / "los dos" / "los cuatro". */
export function groupOfAll(n: number): string {
  if (n <= 1) return "todos";
  if (n === 2) return "los dos";
  return `los ${numberWord(n, "es-MX")}`;
}
