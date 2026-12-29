import type { help as en } from "../en/help";

export const help: typeof en = {
  title: "Ayuda de la app del viaje",
  heading: "Cómo usar la app del viaje",
  lede: "Alguien te invitó a seguir su viaje. Aquí te explicamos cómo entrar, tenerla en tu celular y moverte por la app.",
  languageName: "Español",
  chooseLanguage: "Idioma",
  contents: "En esta página",
  signIn: {
    title: "Entrar",
    steps: [
      "Abre el enlace de la invitación que te mandaron.",
      "Escribe el correo que agregó la persona que te invitó.",
      "Toca Send me a code (mandarme un código). El código te llega por correo en uno o dos minutos.",
      "Escribe el código. Tu sesión queda abierta en ese celular o computadora por unos meses.",
    ],
    noCode: "¿No llega el código en 2 minutos? Revisa spam. Si sigue sin llegar, ese correo todavía no está en la lista o falta que otro viajero lo apruebe: pregúntale a quien te invitó.",
    again: "¿Se cerró tu sesión? Abre el enlace otra vez y pide un código nuevo.",
  },
  homeScreen: {
    title: "Agrégala a tu pantalla de inicio",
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
      steps: [
        "Abre el enlace en Chrome.",
        "Toca el menú {menu} arriba a la derecha.",
        "Toca Agregar a la pantalla principal o Instalar app y luego Instalar.",
        "De ahora en adelante, abre la app desde el ícono nuevo.",
      ],
    },
  },
  around: {
    title: "Cómo moverte por la app",
    lede: "En el celular, las pestañas están abajo. En la computadora, en la barra lateral.",
    tabs: {
      home: "Dónde están los viajeros y qué hacen hoy, en su hora y en la tuya.",
      itinerary: "El plan día por día, con una foto de cada parada.",
      journal: "Lo que los viajeros publican en el camino: lugares, comida y fotos.",
      keepsake: "Cuando termina el viaje: todo el viaje tal como pasó, para recordarlo, compartirlo o imprimirlo.",
      map: "Todos los lugares del plan en un mapa, o elige un día para ver sus paradas en orden.",
    },
    afterTrip: "después del viaje",
    settings: "Toca Ajustes arriba a la derecha (en la computadora, abajo en la barra lateral) para cambiar el idioma entre inglés y español, activar las notificaciones de publicaciones nuevas en el diario o cerrar sesión.",
  },
  privacy: {
    title: "Qué puedes ver",
    body: "Puedes leer el plan, las fotos y el diario. No puedes cambiar nada, y las reservaciones y los costos son privados de los viajeros.",
  },
  questions: "¿Algo más? Pregúntale a quien te invitó.",
};
