/**
 * Every word a notification says, in every language the app has (LANGS): the one place they are written.
 *
 *   title: say((w) => w.document.added.title),
 *   body: say((w, lang) => w.document.added.body(titleIn(lang))),
 *
 * The shape of every notification (decided 2026-12-09):
 *  - title: what happened and in which part of the app, in plain words, about 40 characters at most (phones cut titles). No data
 *    in it, and never the trip's name: the notification already shows the app as its source, and an email its sender.
 *  - body: the thing itself from the trip's data (a title, a name, a date; never money), then a short nudge where one helps.
 *    About 110 characters; callers clip the data they pass in.
 *  - `digest`: the same event in a few words ("New document: Packing list"). Several notifications of one kind held back
 *    overnight go out as one, whose body is these joined (notify-triggers.ts, flushPending).
 *  - Friendly and plain. At most one exclamation mark, and none on money, deadlines or anything that went wrong.
 *  - One name per thing: a part of the app is called what its navigation calls it (src/i18n/<lang>/shell.ts), and deciding
 *    has three verbs: react to options, approve proposals, choose in a group decision.
 *
 * Nothing here names a trip, a place or a person: those arrive as values. Spanish is Mexican, informal, and written for the
 * reader, not translated word for word (scripts/i18n/glossary.es-MX.md). A language missing a template is a type error
 * (`Words`), and notify-words.test.ts says every template aloud in every language.
 */
import { notify as catalogueEn } from "../src/i18n/en/notify";
import { notify as catalogueEs } from "../src/i18n/es-MX/notify";
import { LANGS, type Lang } from "../src/shared/languages";

/** One text in every language. */
export type L = Record<Lang, string>;

/** How an open proposal passes: everyone must approve, more approve than ask for changes, or nobody asks for changes. */
export type PassRule = "all" | "majority" | "silence";
/** How a proposal or a group decision ended. */
export type Outcome = "decided" | "passed" | "declined" | "expired";

/** Data quoted in a notification, cut to `n` characters with an ellipsis. */
export const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** A list of titles("A · B · C…") as a sentence: a full stop unless it already ends in one or was cut short. */
const stop = (s: string) => (/[.…!?]$/.test(s) ? s : `${s}.`);

/** How many options a run found, by Explore list (src/shared/trip-sources.ts SOURCE_KINDS). */
export type ExploreCounts = { food: number; things: number; shops: number; hotels: number };

/** "A, B and C": a list as a sentence says it. */
const listed = (parts: string[], and: string) => (parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} ${and} ${parts.at(-1)}`);
/** "3 new places to eat and 2 things to do": each list that has any, "new" said once, at the first (`fresh`: say it at all). */
function countsEn(c: ExploreCounts, fresh = true): string {
  const parts: ((n: string) => string)[] = [];
  if (c.food) parts.push((n) => `${c.food} ${n}${c.food === 1 ? "place" : "places"} to eat`);
  if (c.things) parts.push((n) => `${c.things} ${n}${c.things === 1 ? "thing" : "things"} to do`);
  if (c.shops) parts.push((n) => `${c.shops} ${n}${c.shops === 1 ? "shop" : "shops"}`);
  if (c.hotels) parts.push((n) => `${c.hotels} ${n}${c.hotels === 1 ? "place" : "places"} to stay`);
  return listed(parts.map((p, i) => p(fresh && i === 0 ? "new " : "")), "and");
}
/** "3 lugares nuevos para comer y 2 cosas que hacer": "nuevos" once, at the first, agreeing with its noun. */
function countsEs(c: ExploreCounts, fresh = true): string {
  const parts: ((nuevo: boolean) => string)[] = [];
  const lugares = (n: number, nuevo: boolean, para: string) => `${n} ${n === 1 ? "lugar" : "lugares"}${nuevo ? (n === 1 ? " nuevo" : " nuevos") : ""} para ${para}`;
  if (c.food) parts.push((nuevo) => lugares(c.food, nuevo, "comer"));
  if (c.things) parts.push((nuevo) => `${c.things} ${c.things === 1 ? "cosa" : "cosas"}${nuevo ? (c.things === 1 ? " nueva" : " nuevas") : ""} que hacer`);
  if (c.shops) parts.push((nuevo) => `${c.shops} ${c.shops === 1 ? "tienda" : "tiendas"}${nuevo ? (c.shops === 1 ? " nueva" : " nuevas") : ""}`);
  if (c.hotels) parts.push((nuevo) => lugares(c.hotels, nuevo, "hospedarse"));
  return listed(parts.map((p, i) => p(fresh && i === 0)), "y");
}

const en = {
  approval: {
    /** A change only a trip owner decides. */
    owner: {
      title: "A proposal needs your decision",
      body: (name: string) => `"${name}" is yours to decide. Approve or decline it in Approvals.`,
      digest: (name: string) => `For you to decide: ${name}`,
    },
    /** New, and waiting on this person. `choice`: a group decision (they choose) rather than a proposal (they approve). */
    opened: {
      title: (choice: boolean): string => (choice ? "A group decision needs your choice" : "A proposal needs your answer"),
      choose: (name: string, when: string | null) => (when ? `"${name}": choose by ${when}.` : `"${name}": open Approvals to choose.`),
      approve: (name: string, when: string | null, rule: PassRule) =>
        !when
          ? `"${name}": open Approvals to answer.`
          : rule === "all"
            ? `"${name}" needs everyone's approval by ${when}.`
            : rule === "majority"
              ? `"${name}" goes into the plan ${when} if more of you approve than ask for changes.`
              : `"${name}" goes into the plan ${when} unless someone asks for changes.`,
      digest: (name: string, choice: boolean) => `${choice ? "New group decision" : "New proposal"}: ${name}`,
    },
    /** It closes within a day and this person has not answered. */
    closing: {
      title: (choice: boolean): string => (choice ? "A group decision closes soon" : "A proposal closes soon"),
      body: (name: string, when: string | null, choice: boolean) =>
        when ? `"${name}" closes ${when}. You haven't ${choice ? "chosen" : "answered"} yet.` : `"${name}": you haven't ${choice ? "chosen" : "answered"} yet.`,
      digest: (name: string, choice: boolean) => `${choice ? "Closing soon" : "Closes soon"}: ${name}`,
    },
    /** Its time is up and nobody answered, so it waits for the first answer. */
    waiting: {
      title: "A proposal is still waiting",
      body: (name: string, when: string | null) =>
        when ? `Nobody has answered "${name}" yet. It stays open until ${when}.` : `Nobody has answered "${name}" yet, so nothing has changed. Be the first to answer.`,
      digest: (name: string) => `Still waiting: ${name}`,
    },
    outcome: {
      title: (o: Outcome): string => (o === "decided" ? "Group decision made" : o === "passed" ? "A proposal passed" : o === "declined" ? "A proposal was declined" : "A proposal expired"),
      body: (name: string, o: Outcome) =>
        o === "decided"
          ? `"${name}" is decided and going into the plan.`
          : o === "passed"
            ? `"${name}" passed and is going into the plan.`
            : o === "declined"
              ? `"${name}": the trip's owner kept the plan as it is, so nothing changes.`
              : `"${name}" wasn't approved in time, so nothing changes.`,
      digest: (name: string, o: Outcome) => `${o === "decided" ? "Decided" : o === "passed" ? "Proposal passed" : o === "declined" ? "Proposal declined" : "Proposal expired"}: ${name}`,
    },
  },
  /** Someone asked the group a question about an idea. `question` is their words, or empty. */
  question: {
    title: "A question for the group in Ideas",
    /** The same question when it is for whoever added the idea (roadmap 5.20). */
    sharerTitle: "A question about your idea",
    body: (idea: string, question: string) => question || `It's about the idea "${idea}". Open Ideas to answer.`,
    digest: (idea: string) => `Question: ${idea}`,
  },
  /** What happened to an idea, said to whoever suggested it. */
  idea: {
    inPlan: {
      title: "Your idea is in the plan!",
      body: (idea: string) => `"${idea}" made it in. Open Ideas to see where it went.`,
      digest: (idea: string) => `Your idea "${idea}" is in the plan`,
    },
    declined: {
      title: "Your idea wasn't added this time",
      body: (idea: string, reason: string) => (reason ? `"${idea}": ${reason}` : `"${idea}" wasn't added. Open Ideas to see why.`),
      digest: (idea: string) => `Your idea "${idea}" wasn't added`,
    },
  },
  booking: {
    /** Free cancellation ends within 24 hours (`soon`) or within three days. */
    cancel: {
      title: (soon: boolean) => `Free cancellation ends ${soon ? "soon" : "in 3 days"}`,
      body: (name: string, when: string) => `${name}: until ${when}. Cancel before then if plans changed.`,
      digest: (name: string) => `Free cancellation: ${name}`,
    },
    /** Something this person said they would book, with its book-by date near. */
    toBook: {
      title: "You have a booking to make",
      body: (name: string, date: string) => `${name}: you said you'd book it. Book by ${date}.`,
      digest: (name: string) => `To book: ${name}`,
    },
    /** Money that falls due today. The amount is never said. */
    payDue: {
      title: (atCheckIn: boolean): string => (atCheckIn ? "Payment due at check-in today" : "Payment due today"),
      body: (name: string) => `${name}: mark it paid in Bookings once it's done.`,
      digest: (name: string) => `To pay: ${name}`,
    },
  },
  journal: {
    /** One new post. `snippet` is its first words, or empty (photos only, or words that must not leave the app). */
    one: {
      title: "New post in the Journal",
      body: (author: string, snippet: string) => (snippet ? `${author}: ${snippet}` : `${author} shared something new. Take a look!`),
      digest: (author: string) => `${author} posted in the Journal`,
    },
    many: {
      title: (n: number) => (n === 1 ? "1 new post in the Journal" : `${n} new posts in the Journal`),
      body: (authors: string) => `From ${authors}. Catch up on the trip!`,
      digest: (n: number) => (n === 1 ? "1 new post in the Journal" : `${n} new posts in the Journal`),
    },
  },
  document: {
    added: {
      title: "New document added",
      body: (title: string) => `${title ? `"${title}"` : "A document"} has been added. Open it once with signal to keep it on your phone.`,
      digest: (title: string) => `New document: ${title}`,
    },
    updated: {
      title: "A document was updated",
      body: (title: string) => `${title ? `"${title}"` : "A document"} has a new version. Open it once with signal to keep it on your phone.`,
      digest: (title: string) => `Updated: ${title}`,
    },
    /** The body of an updated one whose owner said what changed: their line, after the document's title. */
    changed: (title: string, line: string) => (title ? `"${title}": ${line}` : line),
  },
  /**
   * Planning help found new options on the trip's own sites to search (worker/discovery.ts): one notification for a run, never one
   * for each. `c`: how many, by Explore list. `names`: up to two of them, or none when the counts already fill the line.
   */
  explore: {
    found: {
      title: "New places in Explore",
      body: (c: ExploreCounts, names: string[]) => `${stop(`${countsEn(c)}${names.length ? `, including ${names.join(" and ")}` : ""}`)} Have a look and react to your favourites.`,
      digest: (c: ExploreCounts) => `New in Explore: ${countsEn(c, false)}`,
    },
  },
  prep: {
    /** The last week before the trip: what is still open. `list` is the first few titles, `n` how many there are in all. */
    finalWeek: {
      title: (n: number) => (n === 1 ? "1 thing to finish before the trip" : `${n} things to finish before the trip`),
      body: (list: string, n: number) => `${stop(list)} ${n === 1 ? "Tick it off in Prepare." : "Tick them off in Prepare."}`,
    },
    overdue: {
      title: (n: number) => (n === 1 ? "A Prepare task is overdue" : `${n} Prepare tasks are overdue`),
      body: (list: string, n: number) => (n === 1 ? `"${list}" is past its date. Tick it off in Prepare once it's done.` : `${stop(list)} Tick them off in Prepare once they're done.`),
      digest: (list: string, n: number) => (n === 1 ? `Overdue: ${list}` : `${n} tasks are overdue`),
    },
  },
  /** The evening wrap-up: the screen's own name and its own summary line (the catalogue's, so the two never differ). */
  wrapUp: {
    title: catalogueEn.wrap.title,
    body: catalogueEn.wrap.summary,
  },
  /** A traveler added someone who is waiting for another traveler's approval. */
  familyRequest: {
    title: "Someone is asking to see the trip",
    body: (by: string, name: string) => `${by} wants to add ${name}. Approve them if you know them; they can't sign in until then.`,
  },
  /** "Send a test" in Settings. */
  test: {
    title: "Notifications are on",
    body: "This is a test. This is how the trip app will reach you.",
  },
  /** Several notifications of one kind held back overnight, sent as one. `n` is how many notifications, always two or more. */
  held: {
    approval: (n: number) => `${n} updates in Approvals`,
    question: (n: number) => `${n} questions for the group`,
    "idea-resolved": (n: number) => `${n} updates on your ideas`,
    "booking-deadline": (n: number) => `${n} booking reminders`,
    "journal-post": (n: number) => `${n} updates from the Journal`,
    "prep-overdue": (n: number) => `${n} reminders from Prepare`,
    document: (n: number) => `${n} new or updated documents`,
    "explore-new": (n: number) => `${n} updates in Explore`,
    other: (n: number) => `${n} updates`,
  },
};

export type Words = typeof en;

const esMX: Words = {
  approval: {
    owner: {
      title: "Una propuesta espera tu decisión",
      body: (name) => `"${name}" la decides tú. Apruébala o recházala en Aprobaciones.`,
      digest: (name) => `Para que tú decidas: ${name}`,
    },
    opened: {
      title: (choice) => (choice ? "Una decisión del grupo espera tu elección" : "Una propuesta necesita tu respuesta"),
      choose: (name, when) => (when ? `"${name}": elige antes del ${when}.` : `"${name}": abre Aprobaciones para elegir.`),
      approve: (name, when, rule) =>
        !when
          ? `"${name}": abre Aprobaciones para responder.`
          : rule === "all"
            ? `"${name}" necesita la aprobación de todos antes del ${when}.`
            : rule === "majority"
              ? `"${name}" entra al plan el ${when} si más de ustedes la aprueban que piden cambios.`
              : `"${name}" entra al plan el ${when} si nadie pide cambios.`,
      digest: (name, choice) => `${choice ? "Nueva decisión del grupo" : "Nueva propuesta"}: ${name}`,
    },
    closing: {
      title: (choice) => (choice ? "Una decisión del grupo cierra pronto" : "Una propuesta cierra pronto"),
      body: (name, when, choice) => (when ? `"${name}" cierra el ${when}. Aún no ${choice ? "eliges" : "respondes"}.` : `"${name}": aún no ${choice ? "eliges" : "respondes"}.`),
      digest: (name) => `Cierra pronto: ${name}`,
    },
    waiting: {
      title: "Una propuesta sigue esperando",
      body: (name, when) => (when ? `Nadie ha respondido "${name}" todavía. Sigue abierta hasta el ${when}.` : `Nadie ha respondido "${name}" todavía, así que nada cambió. Anímate a responder.`),
      digest: (name) => `Sigue esperando: ${name}`,
    },
    outcome: {
      title: (o) => (o === "decided" ? "Decisión del grupo tomada" : o === "passed" ? "Una propuesta pasó" : o === "declined" ? "Una propuesta fue rechazada" : "Una propuesta se cerró"),
      body: (name, o) =>
        o === "decided"
          ? `Ya se decidió "${name}" y entra al plan.`
          : o === "passed"
            ? `"${name}" pasó y entra al plan.`
            : o === "declined"
              ? `"${name}": quien organiza el viaje dejó el plan como está, así que nada cambia.`
              : `"${name}" no se aprobó a tiempo, así que nada cambia.`,
      digest: (name, o) => `${o === "decided" ? "Decidido" : o === "passed" ? "Propuesta aprobada" : o === "declined" ? "Propuesta rechazada" : "Propuesta cerrada"}: ${name}`,
    },
  },
  question: {
    title: "Una pregunta para el grupo en Ideas",
    sharerTitle: "Una pregunta sobre tu idea",
    body: (idea, question) => question || `Es sobre la idea "${idea}". Abre Ideas para responder.`,
    digest: (idea) => `Pregunta: ${idea}`,
  },
  idea: {
    inPlan: {
      title: "¡Tu idea ya está en el plan!",
      body: (idea) => `"${idea}" ya quedó en el plan. Abre Ideas para ver dónde.`,
      digest: (idea) => `Tu idea "${idea}" está en el plan`,
    },
    declined: {
      title: "Tu idea no entró esta vez",
      body: (idea, reason) => (reason ? `"${idea}": ${reason}` : `"${idea}" no se agregó. Abre Ideas para ver por qué.`),
      digest: (idea) => `Tu idea "${idea}" no se agregó`,
    },
  },
  booking: {
    cancel: {
      title: (soon) => `La cancelación gratis termina ${soon ? "pronto" : "en 3 días"}`,
      body: (name, when) => `${name}: hasta ${when}. Cancela antes si cambiaron los planes.`,
      digest: (name) => `Cancelación gratis: ${name}`,
    },
    toBook: {
      title: "Tienes una reservación por hacer",
      body: (name, date) => `${name}: dijiste que te encargabas de reservarlo. Resérvalo a más tardar el ${date}.`,
      digest: (name) => `Por reservar: ${name}`,
    },
    payDue: {
      title: (atCheckIn) => (atCheckIn ? "Hoy se paga al llegar al hotel" : "Hoy hay un pago pendiente"),
      body: (name) => `${name}: márcalo como pagado en Reservaciones cuando esté hecho.`,
      digest: (name) => `Por pagar: ${name}`,
    },
  },
  journal: {
    one: {
      title: "Nueva publicación en el Diario",
      body: (author, snippet) => (snippet ? `${author}: ${snippet}` : `${author} compartió algo nuevo. ¡Échale un ojo!`),
      digest: (author) => `${author} publicó en el Diario`,
    },
    many: {
      title: (n) => (n === 1 ? "1 publicación nueva en el Diario" : `${n} publicaciones nuevas en el Diario`),
      body: (authors) => `De ${authors}. ¡Ponte al día con el viaje!`,
      digest: (n) => (n === 1 ? "1 publicación nueva en el Diario" : `${n} publicaciones nuevas en el Diario`),
    },
  },
  document: {
    added: {
      title: "Hay un documento nuevo",
      body: (title) => `Se agregó ${title ? `"${title}"` : "un documento"}. Ábrelo una vez con señal para tenerlo en tu celular.`,
      digest: (title) => `Documento nuevo: ${title}`,
    },
    updated: {
      title: "Se actualizó un documento",
      body: (title) => `${title ? `"${title}"` : "Un documento"} tiene una versión nueva. Ábrelo una vez con señal para tenerlo en tu celular.`,
      digest: (title) => `Actualizado: ${title}`,
    },
    changed: (title, line) => (title ? `"${title}": ${line}` : line),
  },
  explore: {
    found: {
      title: "Hay lugares nuevos en Explorar",
      body: (c, names) => `${stop(`${countsEs(c)}${names.length ? `, como ${names.join(" y ")}` : ""}`)} Échales un ojo y reacciona a tus favoritos.`,
      digest: (c) => `Nuevo en Explorar: ${countsEs(c, false)}`,
    },
  },
  prep: {
    finalWeek: {
      title: (n) => (n === 1 ? "1 pendiente antes del viaje" : `${n} pendientes antes del viaje`),
      body: (list, n) => `${stop(list)} ${n === 1 ? "Márcalo como listo en Preparativos." : "Márcalos como listos en Preparativos."}`,
    },
    overdue: {
      title: (n) => (n === 1 ? "Un pendiente de Preparativos se atrasó" : `${n} pendientes de Preparativos atrasados`),
      body: (list, n) => (n === 1 ? `"${list}" ya pasó su fecha. Márcalo en Preparativos cuando quede listo.` : `${stop(list)} Márcalos en Preparativos cuando queden listos.`),
      digest: (list, n) => (n === 1 ? `Atrasado: ${list}` : `${n} pendientes atrasados`),
    },
  },
  wrapUp: {
    title: catalogueEs.wrap.title,
    body: catalogueEs.wrap.summary,
  },
  familyRequest: {
    title: "Alguien pide ver el viaje",
    body: (by, name) => `${by} quiere agregar a ${name}. Aprueba su solicitud si sabes quién es; así podrá entrar.`,
  },
  test: {
    title: "Las notificaciones están activadas",
    body: "Es una prueba. Así te avisará la app del viaje.",
  },
  held: {
    approval: (n) => `${n} novedades en Aprobaciones`,
    question: (n) => `${n} preguntas para el grupo`,
    "idea-resolved": (n) => `${n} novedades de tus ideas`,
    "booking-deadline": (n) => `${n} recordatorios de reservaciones`,
    "journal-post": (n) => `${n} novedades del Diario`,
    "prep-overdue": (n) => `${n} recordatorios de Preparativos`,
    document: (n) => `${n} documentos nuevos o actualizados`,
    "explore-new": (n) => `${n} novedades en Explorar`,
    other: (n) => `${n} novedades`,
  },
};

/** The words in each language. A language added to LANGS without its words here does not compile. */
export const NOTIFY_WORDS: Record<Lang, Words> = { en, "es-MX": esMX };

/** One text in every language: `say((w, lang) => w.question.title)`. `lang` is for values that are themselves per language (a date, a document's title). */
export const say = (text: (w: Words, lang: Lang) => string): L => Object.fromEntries(LANGS.map((lang) => [lang, text(NOTIFY_WORDS[lang], lang)])) as L;
