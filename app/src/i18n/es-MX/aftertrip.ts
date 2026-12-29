/** Después del viaje y la semana previa: el Inicio de los viajeros, el Recuerdo y el "ya están en casa" de la familia. */
import type { aftertrip as en } from "../en/aftertrip";

export const aftertrip: typeof en = {
  home: {
    heading: "De vuelta en casa",
    summary: (days: number, cities: number, km: number | null) =>
      [days === 1 ? "1 día" : `${days} días`, cities === 1 ? "1 ciudad" : `${cities} ciudades`, km ? `${km.toLocaleString("es-MX")} km` : ""].filter(Boolean).join(" · "),
    photos: {
      title: "Fotos del viaje",
      openKeepsake: "Abrir el Recuerdo",
      seeAll: (n: number) => `Ver las ${n} fotos`,
    },
    chapters: {
      title: "Ciudad por ciudad",
      days: (n: number) => (n === 1 ? "1 día" : `${n} días`),
      stops: (n: number) => (n === 1 ? "1 parada" : `${n} paradas`),
      photos: (n: number) => (n === 1 ? "1 foto" : `${n} fotos`),
    },
    balance: {
      title: "Tu saldo",
      youOwe: (who: string, amount: string) => `Le debes ${amount} a ${who}`,
      owesYou: (who: string, amount: string) => `${who} te debe ${amount}`,
      settledLine: "Las cuentas están saldadas: nadie te debe y tú no le debes a nadie.",
      openSpend: "Ver todos los gastos",
    },
    numbers: {
      title: "El viaje en números",
      went: "Paradas a las que fuimos",
      skipped: "Paradas que nos saltamos",
      photos: "Fotos",
      posts: "Publicaciones del diario",
      spent: "Gasto por persona",
      spentNote: "Gastos compartidos, divididos en partes iguales, en tu moneda.",
    },
    story: {
      title: "Termina la historia",
      lede: "Estos días aún no tienen nada en el diario. Con una foto o dos basta.",
      nothingYet: (day: string) => `Todavía nada del ${day}`,
      add: "Agregar fotos",
      showMore: (n: number) => `Mostrar ${n} más`,
      showLess: "Mostrar menos",
      complete: "Todos los días tienen algo en el diario.",
    },
    activity: {
      title: "De la familia",
      reactions: (n: number) => (n === 1 ? "1 reacción nueva" : `${n} reacciones nuevas`),
      replies: (n: number) => (n === 1 ? "1 respuesta nueva" : `${n} respuestas nuevas`),
      posts: (n: number) => (n === 1 ? "1 publicación nueva" : `${n} publicaciones nuevas`),
      read: "Abrir el diario",
    },
    keepsakeBody: "El viaje día por día tal como fue, con tus fotos. Para compartir o imprimir.",
    archive: "Sigue aquí por si lo necesitas",
  },

  finalWeek: {
    countdown: (n: number) => (n <= 0 ? "Hoy salimos" : n === 1 ? "Mañana salimos" : `Faltan ${n} días`),
    title: "Antes de irnos",
    offlineTitle: "Guarda el plan sin conexión",
    offlineBody: "Así los boletos, las direcciones y los mapas funcionan sin señal.",
    firstDay: "Primer día",
    firstNight: "Primera noche",
    leg: (mode: string, route: string, time: string) => `${mode}: ${route}${time ? `, ${time}` : ""}`,
    showDriver: "Muéstrale esto al conductor",
    weather: "El clima del primer día",
    planLinks: "El resto del plan",
  },

  keepsake: {
    lede: "El viaje tal como fue.",
    printAction: "Imprimir o guardar como PDF",
    views: { label: "Cómo verlo", story: "Día por día", photos: "Fotos" },
    photoOrder: { label: "Orden de las fotos", byDay: "Por día", newest: "Las más nuevas primero" },
    route: "Ruta",
    travelers: "Viajeros",
    numbers: {
      days: (n: number) => (n === 1 ? "1 día" : `${n} días`),
      cities: (n: number) => (n === 1 ? "1 ciudad" : `${n} ciudades`),
      stops: (n: number) => (n === 1 ? "1 lugar al que fuimos" : `${n} lugares a los que fuimos`),
      photos: (n: number) => (n === 1 ? "1 foto" : `${n} fotos`),
      posts: (n: number) => (n === 1 ? "1 publicación" : `${n} publicaciones`),
    },
    went: "Fuimos",
    wentVia: { went: "Marcada como hecha", checkin: "Con aviso de llegada", post: "En el diario" },
    checkedInAt: (time: string) => `Aviso de llegada ${time}`,
    plannedOnly: (list: string) => `Planeado: ${list}`,
    photoCount: (n: number) => (n === 1 ? "1 foto" : `${n} fotos`),
    noPhotosAtAll: "Todavía no hay fotos.",
    openPhoto: (alt: string) => `Abrir foto: ${alt}`,
    by: (name: string) => `de ${name}`,
  },

  family: {
    home: "Ya están en casa",
    homeBody: "El viaje terminó y todos están en casa. Así les fue.",
    open: "Abrir el Recuerdo",
    latest: "Últimas publicaciones",
    react: "Toca un corazón o deja una respuesta en una publicación. Las leen todas.",
    over: "El viaje terminó. Las paradas que se hicieron aparecen con lo que publicaron los viajeros. Las demás eran solo el plan.",
  },
};
