/**
 * The names of the app's tabs, sidebar groups and a few pages, in ONE place so the help page (src/portal/help-content.ts), which
 * cannot read a trip's catalogue, says exactly what the app's own tab bar and sidebar say. shell.ts and family.ts take their labels from here.
 * Nothing here names a trip, a place or a person.
 */
import type { navWords as en } from "../en/navWords";

export const navWords: typeof en = {
  /** Nav entries by route group (app/nav.ts): the ones the help page names. */
  nav: {
    home: "Inicio",
    itinerary: "Días",
    journal: "Diario",
    keepsake: "Recuerdo",
    map: "Mapa",
    spend: "Gastos",
    prepare: "Preparativos",
    settings: "Ajustes",
    people: "Personas",
    look: "Aspecto del viaje",
    profile: "Perfil del viaje",
    history: "Historial",
    documents: "Documentos",
  },
  /** Nav sections and sidebar groups. */
  sections: {
    trip: "Viaje",
    explore: "Explorar",
    prepare: "Preparativos",
    collaborate: "Colaborar",
  },
  more: {
    title: "Más",
    pastPlanning: "Planeación anterior",
  },
  /** The followers' name for Home. */
  now: "Ahora",
  feedback: "Comentarios",
  help: "Ayuda",
};
