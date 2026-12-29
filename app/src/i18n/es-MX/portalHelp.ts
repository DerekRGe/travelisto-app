import type { portalHelp as en } from "../en/portalHelp";

export const portalHelp: typeof en = {
  title: "Ayuda",
  heading: "Cómo funciona Travelisto",
  lede: "Cómo entrar, tener la app en tu celular, moverte por un viaje y decirnos qué arreglar o agregar.",
  contents: "En esta página",
  sections: { signIn: "Entrar", install: "Tenla en tu celular", portal: "Tus viajes", around: "Cómo moverte por un viaje", feedback: "Enviar comentarios" },
  signIn: {
    steps: [
      "Abre el enlace de tu invitación, o entra a la dirección de Travelisto que te dieron.",
      "Escribe el correo que usó la persona que te invitó.",
      "Toca Enviar código. El código te llega por correo en uno o dos minutos.",
      "Escribe el código. Tu sesión queda abierta en ese celular o computadora por unos meses.",
    ],
    noCode: "¿No llega el código en 2 minutos? Revisa spam. Si sigue sin llegar, ese correo todavía no está en la lista: pregúntale a quien te invitó.",
    again: "¿Se cerró tu sesión? Abre el enlace otra vez y pide un código nuevo.",
  },
  homeScreen: {
    why: "Así se abre como una app, en pantalla completa, desde su propio ícono. En iPhone también es la única forma de recibir notificaciones.",
    iphone: {
      title: "iPhone y iPad",
      steps: [
        "Abre el enlace en Safari.",
        "Toca Compartir {share} (el cuadro con una flecha hacia arriba). Si no lo ves, toca {more} primero.",
        "Baja, toca Agregar a pantalla de inicio {add} y luego Agregar.",
        "De ahora en adelante, abre la app desde el ícono nuevo.",
      ],
      note: "La primera vez que la abras desde el ícono, vuelve a entrar con tu correo. Es normal: el ícono guarda su propia sesión.",
    },
    android: {
      title: "Android",
      steps: ["Abre el enlace en Chrome.", "Toca el menú {menu} arriba a la derecha.", "Toca Agregar a la pantalla principal o Instalar app y luego Instalar.", "De ahora en adelante, abre la app desde el ícono nuevo."],
    },
  },
  portal: {
    intro: "Travelisto es la puerta de entrada: una sola cuenta para todos los viajes en los que estás.",
    items: [
      "Mis viajes muestra los viajes en los que vas, como organizador o viajero. Siguiendo muestra los viajes que lees desde casa.",
      "Una invitación a un viaje aparece arriba de tus viajes. Toca Aceptar para unirte.",
      "Los botones de idioma de arriba cambian entre inglés y español. Tu elección te sigue a tus viajes.",
      "El menú de tu cuenta, arriba a la derecha, tiene Enviar comentarios y Cerrar sesión.",
    ],
  },
  around: {
    lede: "En el celular, las pestañas están abajo. En la computadora, los mismos lugares están en la barra lateral.",
    roles: {
      title: "Qué ve cada persona",
      traveler: { title: "Viajeros", body: "Puedes leer y cambiar el plan, agregar reservaciones y gastos, y publicar en el diario. Todo lo de abajo es tuyo." },
      follower: { title: "Seguidores", body: "Lees el plan, las fotos y el diario desde casa. No puedes cambiar nada, y las reservaciones y los costos son privados de los viajeros." },
      owner: { title: "Organizadores", body: "Eres un viajero que además cuida el viaje mismo. Ajustes tiene una parte llamada Este viaje: su gente, aspecto, perfil e historial, sus idiomas y sus reglas del grupo." },
    },
    tabsTitle: "Las pestañas del celular",
    tabs: {
      home: "Cómo va el viaje: la cuenta regresiva y lo que falta por hacer antes, y luego lo que pasa hoy.",
      itinerary: "El plan día por día, con una foto de cada parada.",
      explore: "Lugares para quedarse, comer y visitar, y el mapa, para revisar y elegir (viajeros, antes del viaje).",
      prepare: "Listas y guías prácticas para prepararse (viajeros, antes del viaje).",
      journal: "Lo que los viajeros publican en el camino: lugares, comida y fotos. Los seguidores lo tienen como pestaña; los viajeros lo ven durante el viaje y después.",
      keepsake: "Cuando termina el viaje: todo el viaje tal como pasó, para recordarlo, compartirlo o imprimirlo.",
      map: "Todos los lugares del plan en un mapa, o elige un día para ver sus paradas en orden.",
      spend: "Quién pagó qué y quién le debe a quién (viajeros, durante el viaje y después).",
      more: "El camino a todo lo demás, siempre la última pestaña: reservaciones, documentos, las páginas Viaje y Explorar, y Ajustes, Ayuda y Comentarios (viajeros).",
    },
    groupsTitle: "La barra lateral en la computadora",
    groups: {
      top: "Arriba, siempre: Inicio y Días, y luego Documentos hasta que termina el viaje.",
      now: "Luego los dos lugares que más se usan en este momento: Preparativos y Reservaciones antes del viaje, Mapa y Gastos durante el viaje, Diario y Gastos después.",
      hubs: "Luego Viaje y Explorar. Cada uno abre una página con todo lo que contiene: Viaje tiene reservaciones, dinero, el diario y Colaborar (ideas, aprobaciones y la edición del plan); Explorar tiene el mapa, dónde dormir, comida y qué hacer. Después del viaje, Planeación anterior guarda las páginas de planeación para consultar.",
    },
    settings: "Ajustes está abajo en la barra lateral en la computadora. En el celular, los viajeros tocan su inicial arriba a la derecha o abren Más; los seguidores tocan Ajustes arriba a la derecha. Ahí están tu idioma, cómo se muestran los precios, las notificaciones, la ayuda y cerrar sesión.",
    documents:
      "En Documentos están los PDF que preparó el grupo, como una lista de equipaje. Está en Inicio, en Más en el celular y en la barra lateral en la computadora. En cuanto abres uno, se queda en tu dispositivo para cuando no haya señal; Guardar sin conexión, en Preparativos, los guarda todos. Los seguidores no ven los documentos.",
  },
  feedback: {
    body: "¿Algo no funciona, o hay algo que te gustaría que la app hiciera? Cuéntanos con Enviar comentarios. Lo encuentras en el menú de tu cuenta en Travelisto y aquí abajo. Dentro de un viaje se llama Comentarios: abajo en la barra lateral, en Más en el celular y en Ajustes. Antes de enviar te muestra exactamente qué se mandará.",
    shortcut: "En una computadora también puedes presionar {keys} en cualquier lugar.",
    notForTrip: "Los comentarios son sobre la app. Para sugerir algo de un viaje, usa las Ideas de ese viaje.",
    signedOut: "Entra para enviar comentarios.",
    signIn: "Entrar",
  },
  questions: "¿Algo más? Pregúntale a quien te invitó.",
};
