/** Lo que dice una página vacía (D.12): tres versiones, una por rol. Sin tecnicismos; nada aquí dice "votar". */
import type { empty as en } from "../en/empty";

export const empty: typeof en = {
  beforeGo: {
    owner: { title: "No queda nada por hacer antes de irnos", body: "Aquí aparecen las tareas, reservaciones y pagos nuevos con sus fechas." },
    traveler: { title: "No queda nada por hacer antes de irnos", body: "Aquí aparecen las tareas, reservaciones y pagos nuevos con sus fechas." },
    follower: { title: "No queda nada por hacer antes de irnos" },
  },
  days: {
    owner: { title: "Los días todavía no están planeados", body: "Cada día aparece aquí cuando tiene un lugar. Empieza por la ruta.", step: "Planear los días" },
    traveler: { title: "Los días todavía no están planeados", body: "Cada día aparece aquí cuando tiene un lugar. Las ideas que compartas ayudan a armar la ruta.", step: "Comparte una idea" },
    follower: { title: "Los días todavía no están planeados", body: "Cada día aparece aquí cuando los viajeros lo planeen." },
  },
  map: {
    owner: { title: "Todavía no hay nada en el mapa", body: "Los lugares aparecen aquí cuando se eligen.", step: "Agregar un lugar" },
    traveler: { title: "Todavía no hay nada en el mapa", body: "Los lugares aparecen aquí cuando se eligen.", step: "Comparte una idea" },
    follower: { title: "Todavía no hay nada en el mapa", body: "Los lugares aparecen aquí cuando los viajeros los elijan." },
  },
  documents: {
    owner: {
      title: "Todavía no hay documentos",
      body: "Agrega un PDF para que lo lea el grupo, como una lista de equipaje o cómo moverse en el aeropuerto. Cada quien puede guardarlo en su celular para cuando no haya señal.",
      step: "Agregar un documento",
    },
    traveler: {
      title: "Todavía no hay documentos",
      body: "Cuando un organizador agregue un PDF para el viaje, como una lista de equipaje, aparece aquí.",
    },
    follower: { title: "Todavía no hay documentos" },
  },
  journal: {
    owner: { title: "Todavía no hay publicaciones", body: "Escribe lo que pasó: una comida, un show, una vista. Lígalo al plan y también aparece en esa parada.", step: "Escribe la primera publicación" },
    traveler: { title: "Todavía no hay publicaciones", body: "Escribe lo que pasó: una comida, un show, una vista. Lígalo al plan y también aparece en esa parada.", step: "Escribe la primera publicación" },
    follower: { title: "Todavía no hay publicaciones", body: "Aquí aparecerán las publicaciones de los viajeros conforme avance el viaje." },
  },
  keepsake: {
    owner: { title: "Todavía no se ha escrito nada", body: "Las publicaciones, las fotos y los lugares a los que fuimos aparecen aquí, día por día.", step: "Escribir una publicación" },
    traveler: { title: "Todavía no se ha escrito nada", body: "Las publicaciones, las fotos y los lugares a los que fuimos aparecen aquí, día por día.", step: "Escribir una publicación" },
    follower: { title: "Todavía no se ha escrito nada", body: "Las publicaciones, las fotos y los lugares a los que fueron los viajeros aparecen aquí, día por día." },
  },
  ideas: {
    owner: { title: "Todavía no hay ideas", body: "Pega un enlace o escribe unas palabras en el cuadro de arriba. Todos en el viaje lo ven." },
    traveler: { title: "Todavía no hay ideas", body: "Pega un enlace o escribe unas palabras en el cuadro de arriba. Todos en el viaje lo ven." },
    follower: { title: "Todavía no hay ideas", body: "Las ideas de los viajeros aparecen aquí." },
  },
  ideasYoursEmpty: {
    title: "Todavía no has compartido ninguna idea",
    body: (n: number) => (n === 1 ? "1 idea de otra persona está en «De todos»." : `${n} ideas de otras personas están en «De todos».`),
    step: "Ver las de todos",
  },
  decisions: {
    owner: { title: "Todavía no hay nada decidido ni pendiente", body: "Cuando el grupo resuelve algo, se anota aquí con la fecha.", step: "Comparte una idea" },
    traveler: { title: "Todavía no hay nada decidido ni pendiente", body: "Cuando el grupo resuelve algo, se anota aquí con la fecha.", step: "Comparte una idea" },
    follower: { title: "Todavía no hay nada decidido ni pendiente", body: "Cuando el grupo resuelve algo, se anota aquí con la fecha." },
  },
  noOpenQuestions: "No hay preguntas abiertas",
  noDecisionsYet: "Todavía no hay nada decidido",
  people: {
    noTravelers: "Todavía no hay viajeros. Invítalos arriba.",
    noFollowers: "Todavía no hay seguidores. Invítalos arriba.",
  },
  home: {
    title: "Todavía no hay nada que reservar",
    body: "Las reservas y las fechas límite aparecen aquí cuando se elija la ruta.",
    step: "Comparte una idea",
  },
};
