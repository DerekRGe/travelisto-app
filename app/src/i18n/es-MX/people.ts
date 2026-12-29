import type { people as en } from "../en/people";

export const people: typeof en = {
  errors: {
    offline: "No se pudo guardar — revisa tu conexión e intenta de nuevo.",
    signedOut: "No se pudo guardar — tu sesión expiró. Toca Entrar arriba de la página.",
    preview: "No se guardó — esta es una vista previa de solo lectura. Haz los cambios en la app real.",
    archived: "No se guardó — este viaje está archivado, así que no se puede cambiar nada.",
    forbidden: "No se pudo guardar — solo quien lo agregó puede cambiarlo.",
    gone: "No se pudo guardar — ya no existe. La página se va a actualizar.",
    changed: "No se pudo guardar — alguien lo cambió mientras tanto. La página se va a actualizar.",
    tooLate: "Ya es tarde para eliminarlo — quien organiza el viaje ya empezó a trabajar en eso.",
    rejected: "No se pudo guardar — algo no se aceptó. Intenta de nuevo.",
    server: "No se pudo guardar — el servidor tuvo una falla. Intenta de nuevo en un minuto.",
    busy: "No se pudo guardar — demasiados cambios a la vez. Intenta de nuevo en un minuto.",
    storage: "Aún no se envía — el almacenamiento de este celular dejó de responder. Toca Intentar de nuevo; si sigue fallando, vuelve a cargar la app.",
    // fix-code (R10c): el servidor rechazó un cambio de una copia vieja de la app
    outdated: "No se guardó — esta copia de la app está desactualizada. Ciérrala y vuelve a abrirla, luego intenta otra vez.",
  },
  offlineSyncFailed: "Un gasto guardado sin conexión no se pudo sincronizar. Sigue en este celular: abre Gastos para corregirlo, reintentarlo o descartarlo.",
  savedOffline: "Guardado en este celular. Se sincroniza cuando vuelvas a tener conexión.",
  saveOfflineFailed: "No se pudo guardar en este celular. Libera espacio o vuelve a conectarte e intenta de nuevo.",
  offlineCopyFailed: "No se pudo actualizar la copia sin conexión. Libera espacio e intenta de nuevo.",
  deletedOffline: "Eliminado en este celular. Se sincroniza cuando vuelvas a tener conexión.",
  deleteOfflineFailed: "No se pudo guardar este borrado en tu celular. Libera espacio o vuelve a conectarte e intenta de nuevo.",
  uploadFailed: (reason) => `No se pudo agregar: ${reason}.`,
  done: {
    went: "Marcada como «Fuimos».",
    wentHere: "Marcada como «Fuimos». Tu familia ya ve que están ahí.",
    skipped: "Marcada como «Saltada».",
    undecided: "Otra vez sin decidir.",
    reordered: "Nuevo orden guardado para todos.",
    orderReset: "De vuelta al orden del plan.",
    voted: "Reacción guardada.",
    voteCleared: "Reacción quitada.",
  },
  // ---- fix-code (U10, R4, R5): las palabras de la cola de cambios ----
  queuedWrite: "Guardado en este teléfono. Se envía cuando vuelvas a tener conexión.",
  needsUpdate: (n) => (n === 1 ? "1 cambio en este teléfono necesita actualizar la app para poder enviarse. Vuelve a abrir la app para actualizarla." : `${n} cambios en este teléfono necesitan actualizar la app para poder enviarse. Vuelve a abrir la app para actualizarla.`),
  needsUpdateDiscarded: "Descartado. Esos cambios no se enviarán.",
  parked: {
    count: (n) => (n === 1 ? "1 cambio no se pudo enviar." : `${n} cambios no se pudieron enviar.`),
    late: (n) => (n === 1 ? "Este cambio se hizo sin conexión y llegó demasiado tarde." : `${n} cambios se hicieron sin conexión y llegaron demasiado tarde.`),
    retry: "Reintentar",
    discard: "Descartar",
    discarded: "Descartado. Esos cambios se deshicieron en este teléfono.",
  },
};
