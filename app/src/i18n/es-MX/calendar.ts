/** Vista semanal del itinerario (issue 73). */
import type { calendar as en } from "../en/calendar";

export const calendar: typeof en = {
  heading: "Calendario del viaje",
  legend: "Las cajas son el plan, a la hora local del viaje. Una caja con un avión es un vuelo, dibujado en la zona horaria que elegiste. Las franjas rayadas son horas en las que alguien no puede unirse; toca una para leerla.",
  legendFollower: "Las cajas son el plan, a la hora local del viaje. Una caja con un avión es un vuelo, dibujado en la zona horaria que elegiste.",
  gridLabel: (range: string) => `Calendario, ${range}`,
  zoneNote: (trip: string, chosen: string) => `Las horas van en formato de 24 horas. Lo del plan está en la hora local del viaje${trip ? ` (${trip})` : ""}. Los vuelos se muestran en la hora de ${chosen}.`,
  zoneLabel: "Mostrar los vuelos en",
  /** On the selector itself, before the zone it shows: "Flights: WET". */
  zoneShown: "Vuelos",
  /** Over the hours: the plan is on the place's own clock, whatever zone the flights are shown in. */
  localTime: "Hora local",
  zoneDevice: (zone: string) => `Este dispositivo: ${zone}`,
  zoneGroupTrip: "Zonas de este viaje",
  zoneGroupAll: "Todas las zonas",
  helpLabel: "Acerca de este calendario",
  zoneName: (place: string) => `Hora de ${place}`,
  flightTimes: (from: string, to: string, length: string) => `${from} → ${to} · ${length}`,
  flightLabel: (day: string, from: string, to: string, zone: string, length: string, route: string) => `${day}: vuelo, de ${from} a ${to} en ${zone}, ${length}. ${route}`,
  flightRoute: (number: string, from: string, to: string) => [number, from && to ? `${from} a ${to}` : from || to].filter(Boolean).join(", "),
  wait: (length: string) => `Espera de ${length}`,
  lengthUnknown: "Se desconoce la duración del vuelo",
  outsideTrip: "Fuera del viaje",
  anyTime: "A cualquier hora",
  anyTimeLabel: (day: string) => `${day}, a cualquier hora`,
  nothingThesePlanned: "No hay nada planeado en estos días.",
  openDay: (day: string) => `Abrir ${day}`,
  earlier: "Días anteriores",
  later: "Días siguientes",
  page: (n: number, of: number) => `${n} de ${of}`,
  stopLabel: (day: string, range: string, title: string) => `${day}, ${range}: ${title}`,
  stopLabelClash: (day: string, range: string, title: string, names: string) => `${day}, ${range}: ${title}. ${names} no disponible`,
  awayLabel: (name: string, day: string, range: string, reason: string) => `${name} no disponible el ${day}, ${range}${reason ? `: ${reason}` : ""}`,
  clash: (names: string) => `${names} no disponible`,
  closeDetail: "Cerrar",
  hours: (from: string, to: string) => `${from} a ${to}`,
};
