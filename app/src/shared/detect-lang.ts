/** Which of the app's two languages a short text is written in (client and worker share it). */
import type { Lang } from "./api";

// Common words that only one of the two languages uses (no "a", "no", "me", "son"…).
const ES = new Set(
  "el la los las de del que y en por para con una un es está están se su sus al lo como más pero ya este esta esto estos eso hay muy también sí porque cuando donde dónde qué cómo cuál quién nos les le yo tú él ella ellos nosotros ustedes hoy mañana ayer bien gracias hola vamos podemos puedo quiero tenemos hotel comida mejor creo".split(
    " ",
  ),
);
const EN = new Set(
  "the and to of is are was were be it this that these those for with you your we our they them their have has had not but at can could would should will just what which who when where how why there here about from then than also maybe think thanks hi lets let's good great like".split(
    " ",
  ),
);

/** The language a short text is written in, or null when it can't tell (too short, names only). */
export function detectLang(text: string): Lang | null {
  const words = text.toLowerCase().match(/[a-záéíóúüñ']+/g) ?? [];
  let es = (text.match(/[áéíóúñ¿¡]/gi) ?? []).length * 2;
  let en = 0;
  for (const w of words) {
    if (ES.has(w)) es++;
    if (EN.has(w)) en++;
  }
  if (es === en) return null;
  return es > en ? "es-MX" : "en";
}

