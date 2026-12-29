/**
 * The trip's dates as interface text, from the trip settings (src/shared/trip-settings.ts), so the catalogs never hold a
 * copy that goes stale when the dates move (scripts/trip-settings.test.ts checks for copies).
 *
 *   en.short(TRIP_START, TRIP_END)   // "1–28 Feb"
 *   en.long(TRIP_START, TRIP_END)    // "1–28 February 2027"
 *   es.long(TRIP_START, TRIP_END)    // "del 1 al 21 de febrero de 2027"
 */
const EN = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const ES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const parts = (iso: string) => ({ y: Number(iso.slice(0, 4)), m: Number(iso.slice(5, 7)) - 1, d: Number(iso.slice(8, 10)) });

export const en = {
  /** "1 Feb" */
  day: (iso: string) => `${parts(iso).d} ${EN[parts(iso).m].slice(0, 3)}`,
  /** "1–28 Feb", "30 Jan – 2 Feb" */
  short(a: string, b: string) {
    const [x, y] = [parts(a), parts(b)];
    return x.m === y.m ? `${x.d}–${y.d} ${EN[y.m].slice(0, 3)}` : `${en.day(a)} – ${en.day(b)}`;
  },
  /** "1–28 February 2027" */
  long(a: string, b: string) {
    const [x, y] = [parts(a), parts(b)];
    return x.m === y.m ? `${x.d}–${y.d} ${EN[y.m]} ${y.y}` : `${x.d} ${EN[x.m]} – ${y.d} ${EN[y.m]} ${y.y}`;
  },
};

export const es = {
  /** "1 feb" */
  day: (iso: string) => `${parts(iso).d} ${ES[parts(iso).m].slice(0, 3)}`,
  /** "1–28 feb" */
  short(a: string, b: string) {
    const [x, y] = [parts(a), parts(b)];
    return x.m === y.m ? `${x.d}–${y.d} ${ES[y.m].slice(0, 3)}` : `${es.day(a)} – ${es.day(b)}`;
  },
  /** "del 1 al 21 de febrero de 2027" */
  long(a: string, b: string) {
    const [x, y] = [parts(a), parts(b)];
    return x.m === y.m ? `del ${x.d} al ${y.d} de ${ES[y.m]} de ${y.y}` : `del ${x.d} de ${ES[x.m]} al ${y.d} de ${ES[y.m]} de ${y.y}`;
  },
};
