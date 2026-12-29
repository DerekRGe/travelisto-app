# Spanish (es-MX) starter glossary

The engine's own words, true of every trip. The translator of a published plan (scripts/translate-published.ts) gives it to the model
for every trip; a trip's own note `i18n/glossary.es-MX.md` is added after it (its place names, names never translated, how a
recurring thing is called). The interface catalogues (src/i18n/es-MX/) use the same words. Nothing here names a trip, place or person.

The prompt itself (scripts/i18n/run.ts, `systemPrompt`) already says: Mexican Spanish with *tú* and *ustedes*, the same length or
shorter, what is never changed (names, dates, times, prices, numbers, codes, links), place names as written, dish names, TBD. Those
rules are not repeated here.

## Style
- Plain words, the tone of the English. No stiff or machine-sounding phrases ("Por favor, proceda a…", "Cabe mencionar que…").
- Accents and ñ always (*Día*, *Sí*, *Compañía*).
- Mexican words where Spain's differ: *boleto* (not *billete*), *celular* (not *móvil*), *reservación* (not *reserva*), *chofer*,
  *agregar* (not *añadir*), *platillo* for a dish.
- Weekdays and months in lowercase, short forms without a period: *lun 15 nov*, *15–18 nov*. Times stay 24-hour: never add
  *a. m.* or *p. m.*.
- A stop is *parada* (feminine): *la parada*, *agregada*, *quitada*.
- A plan item has no one gender: say *lo* in general ("lo está reservando").

## The plan's words
| English | Español (MX) | Notes |
|---|---|---|
| trip | viaje | |
| day / Day 3 | día / Día 3 | |
| itinerary | itinerario | in prose; the page is *Días* |
| stop (on a day) | parada | |
| leg (of the route) | trayecto | |
| transfer | traslado | |
| day trip | excursión de un día | |
| route | ruta | |
| destination | destino | |
| idea | idea | |
| proposal (a change set) | propuesta | |
| approve / ask for changes | aprobar / pedir cambios | proposals only |
| react / top pick / yes / no | reaccionar / favorita / sí / no | options only; never *votar* |
| choose / decided (group decision) | elegir / decidido | |
| booking / book / booked | reservación / reservar / reservado | never *reserva* |
| confirmation number | número de confirmación | |
| free cancellation | cancelación gratis | |
| deposit | anticipo | |
| ticket | boleto | |
| flight | vuelo | |
| prep task | pendiente | the Prepare page's tasks |
| packing | maleta | |
| budget / estimate / approx. | presupuesto / estimado / aprox. | |
| spend / expense | gastos / gasto | |
| per night / per person | por noche / por persona | |
| exchange rate | tipo de cambio | |
| lodging / misc | hospedaje / varios | |
| sights | atracciones | |
| tour pickup | punto de encuentro | |
| must eat / street food | imperdible / comida callejera | |
| stay / eat / do | dónde dormir / dónde comer / qué hacer | city sections |
| getting around | cómo moverse | |
| book ahead / book by … | reservar con tiempo / reservar a más tardar el … | |
| on sale | a la venta | |
| immigration / visa-free entry | migración / entrada sin visa | |
| power bank | batería portátil | |
| e.g. | p. ej. | |

## Item and idea states
| English | Español (MX) |
|---|---|
| idea / suggested | idea |
| shortlist / shortlisted | lista corta / en la lista corta |
| chosen | elegido |
| not going / rejected | no vamos / descartado |
| pending | pendiente |
| done | listo |
| open / in the plan / not this time (an idea) | abierta / en el plan / esta vez no |

## The app's page names (when the plan points at a page)
| English | Español (MX) |
|---|---|
| Home | Inicio |
| Days | Días |
| Map | Mapa |
| Explore | Explorar |
| Destinations / Hotels / Food / Experiences and Events / Shopping / Transport | Destinos / Hoteles / Comida / Experiencias y eventos / Compras / Transporte |
| Prepare | Preparativos |
| Bookings | Reservaciones |
| Budget / Spend | Presupuesto / Gastos |
| Journal | Diario |
| Keepsake | Recuerdo |
| Ideas / Approvals | Ideas / Aprobaciones |
| Settings | Ajustes |
