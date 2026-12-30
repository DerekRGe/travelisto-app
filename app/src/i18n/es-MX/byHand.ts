import { groupOfAll } from "../count";
import type { byHand as en } from "../en/byHand";

export const byHand: typeof en = {
  waits: {
    idea: "Esperando a quien organiza el viaje",
    ideaBody: "Espera a quien organiza el viaje, que puede agregarla al plan en Editar plan. Todos pueden reaccionar mientras tanto.",
    passed: (days) => `Pasó hace más de ${days} días y todavía no está en el borrador. Quien organiza el viaje puede hacer el cambio en Editar plan y publicarlo.`,
    booking: (name) => `${name}: hay una reservación, pero el plan no lo muestra como elegido. Quien organiza el viaje puede ponerlo en Elegido en Editar plan.`,
    cancelled: (name) => `${name}: esta reservación se canceló, pero el plan todavía la muestra. Quien organiza el viaje puede cambiar el lugar en Editar plan.`,
    email: (action) => `Agrega la reservación tú: abre el lugar y toca "${action}".`,
  },
  reachesPlan: "Aprobar guarda tu respuesta; el plan todavía no cambia. Cuando una propuesta pasa, quien organiza el viaje la agrega al borrador, y todos la ven cuando se publica el borrador.",
  flow: "Comparte una idea → todos pueden reaccionar → quien organiza el viaje la agrega al plan.",
  approvals: {
    steps: [
      { title: "Comparte una idea", body: "Un TikTok, un restaurante, un hotel o un cambio, en la página de Ideas." },
      { title: "Platíquenla", body: "Ahí todos pueden reaccionar y comentar. Quien organiza el viaje decide qué sigue." },
      { title: "El grupo responde", body: "Cuando un cambio se pone como propuesta, apruébala o pide cambios con una nota." },
      { title: "Entra al borrador", body: "Quien organiza el viaje la agrega en Editar plan, y todos la ven cuando se publica el borrador." },
    ],
    none: "Quien organiza el viaje lee las ideas del grupo y cambia el plan. Un cambio que se pone como propuesta aparece aquí para que todos respondamos.",
    noneOwner: "Lee las ideas del grupo en Ideas y cambia el plan tú en Editar plan. Un cambio que se pone como propuesta aparece aquí.",
    approvedAll: (n) => `Aprobada. Ya son ${groupOfAll(n)}: pasa. Ahora quien organiza el viaje la agrega al borrador.`,
    pickedAll: (title) => `Ya eligieron todos: ${title}. Ahora quien organiza el viaje lo agrega al borrador.`,
    approvedToast: "Aprobado. Todavía no está en el plan: agrégalo en Editar plan y publícalo.",
    approvedBy: (name) => `${name} lo aprobó. Ahora quien organiza el viaje lo agrega al borrador.`,
    approvedByOwner: "Quien organiza el viaje lo aprobó, y ahora lo agrega al borrador.",
  },
  suggest: {
    sent: "Sugerencia enviada. Todos la pueden ver en Ideas.",
    intro: ". ¿No te convence? Di qué cambiarías. Va a Ideas, donde todos pueden reaccionar, y quien organiza el viaje decide.",
    addIntro: ": ¿qué agregarías? Va a Ideas, donde todos pueden reaccionar, y quien organiza el viaje decide.",
  },
  forward: {
    short: "Para guardar los archivos de una confirmación con el viaje, reenvía el correo a",
    shortPhone: "Guarda sus archivos: reenvía el correo a",
    kept: (n) => (n === 1 ? "1 correo reenviado" : `${n} correos reenviados`),
    noneBody: (address) => `Reenvía un correo de confirmación a ${address} para guardar sus archivos con el viaje. Luego agrega la reservación tú.`,
    forwardedBy: (user, ago) => `Reenviado por ${user} ${ago}`,
    home: "Manda cualquier confirmación a esta dirección para guardar sus archivos con el viaje. Luego agrega la reservación en Reservaciones.",
    dialog: (address) => `Envíalo a ${address} para guardar sus archivos con el viaje. Luego llena la reservación aquí abajo.`,
    dialogNoAddress: "Llena la reservación aquí abajo. Puedes agregar la confirmación como archivo.",
    offline: "Necesita conexión.",
  },
  firstStep: "O llena primero el perfil del viaje.",
  newTripNext: "Abre el viaje y agrega los primeros lugares en Editar plan.",
  whereHint: "Se ve con el evento.",
  photo: "Aquí nadie busca fotos por su cuenta. Puedes agregar la tuya.",
  profile: {
    lede: "Lo que el grupo quiere del viaje, para que quien lo planea lo ajuste al grupo.",
    notesHelp: "Se guarda con el viaje, para quien lo planea.",
    resourcesLede: "Listas de videos, blogs, artículos y hojas de cálculo que ayudan a planear. Puedes agregar más después en la página Perfil del viaje.",
    resourcesPanelLede: "Listas de videos, blogs, artículos y hojas de cálculo que ayudan a planear. Cada uno se guarda en cuanto lo agregas.",
    sourcesTitle: "Sitios para revisar",
    sourcesLede: "Sitios que vale la pena ver para encontrar lugares y eventos de este viaje: una guía de la ciudad, una página de qué hacer, una revista de cartelera. Ábrelos desde aquí y agrega lo que te guste a Explorar.",
    sourcesAddressHelp: "Un sitio, o una sección: example.org o example.org/eat.",
  },
};
