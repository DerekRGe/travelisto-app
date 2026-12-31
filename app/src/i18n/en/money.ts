import { tripSettings } from "../../shared/trip-settings";
/** Money: prices and quotes, the Budget, Spend and Bookings pages, and the booking / price / spend dialogs. */
export const money = {
  /** Quote basis chips ("That price is …"). */
  basis: { per_night: "Per night", per_person: "Per person", total: "Total" } as Record<string, string>,
  /** Short suffix after an amount: "€2,100/night", "€380 pp", "€1,200 total". */
  basisSuffix: { per_night: "/night", per_person: " pp", total: " total" } as Record<string, string>,
  /** Longer suffix in a price card: "€2,100 / night". */
  basisLong: { per_night: " / night", per_person: " per person", total: " total" } as Record<string, string>,
  nights: (n: number) => `${n} night${n === 1 ? "" : "s"}`,
  people: (n: number) => `${n} ${n === 1 ? "person" : "people"}`,
  /** "€6,300 for 3 nights" */
  forUnits: (amount: string, units: string, datesUnknown: boolean) => `${amount} for ${units}${datesUnknown ? " (stay dates not set)" : ""}`,
  aboveEstimate: (amount: string) => `${amount} above estimate`,
  belowEstimate: (amount: string) => `${amount} below estimate`,
  withinEstimate: "within estimate",
  /** "1 Oct, 14:32" */
  stamp: (date: string, time: string) => `${date}, ${time}`,
  /** Fallback when a link has no readable site name. */
  theSite: "the site",
  showPricesIn: "Show prices in",
  /** The trip's currencies (roadmap D.3): adding one, and saying which have no rate. */
  currencies: {
    add: "Add a currency",
    addTitle: "Add a currency",
    addLede: "Everyone on the trip can then see prices in it and enter amounts in it.",
    currency: "Currency",
    choose: "Choose a currency",
    addButton: "Add",
    adding: "Adding…",
    added: (code: string) => `${code} added. Everyone on the trip can use it now.`,
    pickOne: "Choose a currency first.",
    noRateToAdd: "There is no daily exchange rate for that currency, so it can't be added: prices couldn't be shown in it.",
    ratesUnavailable: "Exchange rates can't be checked right now. Try again in a while.",
    offline: "Adding a currency needs a connection. Try again when you have signal.",
    tooMany: "This trip already has as many currencies as it can hold.",
    unknown: "That isn't a currency the app knows.",
    travelersOnly: "Only travelers can add a currency.",
    failed: "That currency couldn't be added. Try again.",
    /** Under the switch: the trip's currencies with no exchange rate. */
    noRate: (codes: string, n: number) => (n === 1 ? `No exchange rate for ${codes} yet, so prices can't be shown in it.` : `No exchange rates for ${codes} yet, so prices can't be shown in them.`),
  },
  /** Where an exchange rate came from (shared/fx rateLabel). */
  rateWords: { card: "card rate", ecb: (date: string) => `ECB ${date}`, estimated: "estimated rate" },
  /** Where a price or booking came from. Stored values stay English; only these labels change. */
  sources: {
    Other: "Other",
    "Hotel direct": "Hotel direct",
    "Restaurant direct": "Restaurant direct",
    "Operator direct": "Operator direct",
    "Airline direct": "Airline direct",
    "Operator / hotel direct": "Operator / hotel direct",
    "Rental company": "Rental company",
    "Details to come": "Details to come",
  } as Record<string, string>,
  optional: "(optional)",
  offlineSave: "You're offline or signed out. Reconnect to save.",
  justTheNumber: (example: string) => `Just the number, e.g. ${example}.`,
  cardNumberOnly: (example: string) => `Just the number from your card statement, e.g. ${example}.`,
  pickCardCurrency: (cur: string) => `Pick the currency your card charged in (not ${cur}).`,
  currency: "Currency",
  yourCardCharged: "Your card charged",
  /** Label for the currency the card charged in. */
  chargedIn: "In",
  keep: "Keep",

  quotes: {
    quoted: "quoted",
    quotedBy: (price: string, who: string, when: string) => `${price} · Quoted by ${who}, ${when}`,
    estimateNoPrice: (original?: string) => `Estimate, no real price yet${original ? ` (${original})` : ""}`,
    priceRegion: "Price",
    estimate: "Estimate",
    noPriceYetSuffix: " · no real price yet",
    noPriceYet: "No real price yet",
    addPrice: "Add price",
    priceHistory: "Price history",
    nPrices: (n: number) => ` · ${n} prices`,
    link: "Link",
    via: (source: string) => `via ${source}`,
    deletePrice: "Delete price",
    deleteThisPrice: "Delete this price",
    // Add price dialog
    enterPrice: "Enter the price you saw.",
    fullLink: "Paste the full link, starting with https://",
    added: "Price added",
    savePrice: "Save price",
    intro: "The real price you saw, so we can compare while we decide. It goes into the budget too.",
    price: "Price",
    pricePlaceholder: "e.g. 2100",
    thatPriceIs: "That price is",
    totalForAll: "Total for all of us",
    where: "Where",
    whereOther: "Where (other)",
    wherePlaceholder: "e.g. Booking.com, the café, the tour guide",
    note: "Note",
    notePlaceholder: "Breakfast included, free cancellation until…, room type…",
  },

  bookings: {
    lede: "What still needs booking, and what's locked in. Open anything for details or to say you booked it.",
    aBooking: "A booking",
    booked: "Booked",
    nothingWaiting: "Nothing waiting on a booking",
    nothingWaitingBody: "Once we choose something that needs booking, it shows up here with a countdown.",
    noDeadline: "No booking deadline",
    offline: "You're offline or signed out. Reconnect to report a booking.",
    maybe: "Maybe",
    maybeWhy: "Shortlisted, not chosen yet",
    /** To book toolbar chip: shortlisted items join their city's list */
    /** A chip with the count beside it; pressed shows them. */
    maybes: "Maybes",
    emails: "Emails",
    nothingBooked: "Nothing booked yet",
    nothingBookedBody: "Flights, car hire, hotels and tickets show up here once someone reports them.",
    fullLog: "Full bookings log",
    view: "View",
    calendar: "Calendar",
    list: "List",
    // Tabs, groups and rows
    tabs: "Bookings",
    toBook: "To book",
    doNow: "Do now",
    /** On the trip, closed: never booked, and its day has passed. */
    dayGone: "Their day has passed",
    otherPlaces: "Other",
    freeCancelTill: (date: string) => `Free cancel till ${date}`,
    /** Banner: "Free cancellation ends today: AC29 Testport → Faraway" */
    cancelEnds: (when: string) => `Free cancellation ends ${when}:`,
    andMore: (n: number) => `+${n} more`,
    tickets: (n: number) => `${n} ${n === 1 ? "ticket" : "tickets"}`,
    // Sheets
    shortlistedNote: "Shortlisted, not chosen yet. Book it only once the group picks it.",
    seeInPlan: "See it in the plan",
    confirmation: "Confirmation",
    copyRef: "Copy confirmation number",
    refCopied: "Confirmation number copied.",
    cancellation: "Cancellation",
    freeUntil: (date: string, when: string) => `Free until ${date} (${when})`,
    cancelPassed: (date: string) => `Free cancellation ended ${date}`,
    /** Booked sheet: one card per confirmation number */
    confirmations: (n: number): string => (n === 1 ? "Confirmation number" : "Confirmation numbers"),
    noRef: "No confirmation number",
    /** "Booked by Casey · 2 hours ago" */
    bookedBy: (name: string, ago: string) => `Booked by ${name} · ${ago}`,
    details: "Details",
    /** Booked tab group heading for bookings without a date */
    noDate: "No date",
    /** A car hire's sheet: the drives that use the car */
    covers: "This booking covers",
    /** Row line 2 on a car hire: "3 drives" (any other kind: "3 legs") */
    drives: (n: number) => `${n} ${n === 1 ? "drive" : "drives"}`,
    legs: (n: number) => `${n} ${n === 1 ? "leg" : "legs"}`,
    // Report dialog
    otherWho: "Type who you booked with, or add the confirmation number.",
    pickWho: "Add the confirmation number, or pick who you booked with under More details.",
    addPaidFirst: "Add the amount paid first.",
    saved: "Booking saved. Thanks!",
    saveBooking: "Save booking",
    addedTo: ". It's added to the bookings list and the budget.",
    /** Correcting or cancelling a booking report */
    edit: "Edit",
    editReport: (who: string) => `Edit or cancel ${who}'s booking`,
    editBooking: "Edit booking",
    editingNote: (who: string) => `. Booked by ${who}. Fix anything that's wrong, or cancel it if it fell through.`,
    cancelBooking: "Cancel booking",
    /** Cancellation cutoffs (exact time or date only) */
    tripTime: "trip time",
    noTimeGiven: "(no time given)",
    cutoffTime: "Time",
    cutoffZone: "Time zone",
    cutoffTimeHint: "Add the time if the booking states one (e.g. before 18:00). Leave it empty if it only gives a date.",
    confirmCancelBooking: "Yes, cancel it",
    cancelledToast: "Booking cancelled. What was paid still counts until you record a refund.",
    alreadySaved: "This booking was already saved with different details. Close this and use Edit on the Bookings page to fix it.",
    changedMeanwhile: "Someone changed or cancelled this booking meanwhile. Close this and open it again.",
    updated: "Booking updated.",
    bookedWith: "Booked with",
    orConfirmation: "(or add the confirmation number)",
    bookedWithOther: "Booked with (other)",
    otherPlaceholder: "e.g. Viator, the tour operator, Booking.com",
    confirmationNumber: "Confirmation number",
    confirmationPlaceholder: "e.g. 1128843921",
    amountPaid: "Amount paid",
    correctOriginalPayment: "This report repeats an existing payment. Correct the money on the original booking report. Choose New payment only when additional money was paid.",
    reconcileLegacyPayment: "Historical reports share this payment. Keep its money, provider, reference, travelers and deposit details unchanged to avoid counting it twice. Reconcile those reports before correcting the shared amount; explicitly choose New or Existing payment to regroup a report. New payment is only for additional money.",
    keepPayment: "Keep current payment",
    refundIdentityLocked: "This payment has refund history. Reconcile its refunds before changing money, coverage or payment identity; notes and cancellation details can still be edited.",
    paymentIdentity: "Payment",
    addPayment: "Add payment",
    newPayment: "New payment (additional money paid)",
    existingPayment: "Existing payment",
    pickPayment: "Choose new or existing payment",
    paymentIdentityHint: "Choose an existing payment for another report of the same ticket or shared booking. Choose new only when more money was paid.",
    existingPaymentHint: (payer: string) => `This repeats ${payer}'s original payment and locked rate. It adds coverage without counting the money again.`,
    paidRateHint: "The paid amount uses the rate on its payment day.",
    /** Report form: paid already, or paid at check-in / on the day */
    whenPaid: "Paid yet?",
    paidNow: "Paid",
    payLater: "Pay later",
    expectedAmount: "Expected amount",
    expectedHint: "What we'll pay at check-in or on the day. It isn't counted as spent until someone marks it paid.",
    expectedPayer: "Who will pay",
    addExpectedFirst: "Add the amount you expect to pay.",
    /** Pay later: when it's charged (the item's day unless changed) */
    dueOn: "Due",
    dueHint: "The day it's paid or charged. Booking.com may charge the card a few days before the stay.",
    deposit: "This payment is a deposit",
    totalCost: "Full booking price",
    totalUnknown: "Leave blank if unknown",
    totalHint: "Include the deposit. The remaining balance uses the current planning rate; when unknown, the budget keeps the estimate.",
    totalAtLeastPaid: "Enter a full price at least as large as the amount paid.",
    depositPaid: "deposit paid",
    paidOn: "Paid on",
    /** Whose card or account paid, when someone booked it for them */
    paidBy: "Paid by",
    paidByHint: "Whoever's card or account paid. Settle up credits them, not whoever booked it.",
    paidByAllReports: "This changes who paid on every report of this payment.",
    /** "Paid by Blair", beside "Booked by Alex" when they differ */
    paidByLine: (name: string) => `Paid by ${name}`,
    fromStatement: "From your statement",
    rateLocked: "The rate is locked to the day you paid. Add what your card charged to lock your card's real rate instead.",
    freeCancelUntil: "Free cancellation until",
    /** Refunds on a cancelled or replaced booking */
    refund: {
      title: "Refund",
      viewBooking: "View booking",
      paymentsList: "Payments and refunds",
      activePaid: "Paid · record or manage a refund",
      sharedNetHint: "Money received reduces this payment's cost for its original travelers equally. Cancelling a seat does not change that split. The original payer receives the refund credit. Record any different allocation separately in Spend.",
      record: "Record a refund",
      noneRecorded: "Paid, no refund recorded. It still counts as paid until a refund is received.",
      received: "Received",
      pending: "Pending",
      pendingHint: "A pending refund doesn't count until you mark it received.",
      amount: "Amount back",
      amountError: "How much came back? Just the number.",
      fee: "Fee they kept",
      feeHint: "Just for the record: the amount back is already after the fee.",
      receivedOn: "Received on",
      markReceived: "Mark received",
      remove: "Remove",
      tooMuch: "That's more than what was paid.",
      saved: "Refund saved.",
    },
    cancelHint: "It goes on the Bookings page's list of cancellation deadlines.",
    notes: "Notes",
    notesPlaceholder: "Cancellation terms, who's covered, seat numbers…",
    noCards: "Don't enter card numbers or passport details here.",
    /** Report dialog, for a leg several of us take: who this booking covers. */
    forWhom: "Who is this booking for?",
    forWhomHint: "Flights are often booked one person at a time. It shows as booked once everyone on it has booked.",
    pickSomeone: "Pick at least one person.",
    /** To book row: "Still to book: Blair" */
    stillToBook: (names: string[]) => `Still to book: ${names.join(" & ")}`,
    /** Report dialog (G1): the two easy paths, then the short form */
    offlineNeeds: "Needs a connection. Or forward the email now and it will be added.",
    forwardTitle: "Forward the confirmation email",
    forwardBody: (address: string) => `Send it to ${address}. We read it and add the booking, so there's nothing to fill in.`,
    forwardBodyNoAddress: "Forward it to the trip's booking address and it's added for you.",
    copyAddress: "Copy address",
    fileTitle: "Add a screenshot or PDF",
    fileBody: "From your camera roll or files. It's kept as the ticket, even before you have a confirmation number.",
    chooseFile: "Choose a file",
    removeFile: (name: string) => `Remove ${name}`,
    fileTypeError: "Only PDFs and images can be added.",
    fileOnlyNote: "Saved with the file as \"Details to come\". Add the confirmation number later with Edit.",
    fileFailed: (name: string) => `The booking is saved, but ${name} didn't upload. Open it and add the file again.`,
    orEnter: "Or enter the basics",
    moreDetails: "More details",
    moreDetailsHint: "Who you booked with, deposit, card charge, cancel-by, notes",
    /** To book owners (G2) */
    illBookThis: "I'll book this",
    ownerIs: (name: string) => `${name} is booking this`,
    ownerChange: (name: string) => `${name} is booking this. Change`,
    ownerMenu: "Who's booking this?",
    ownerHandTo: (name: string) => `Hand to ${name}`,
    ownerRelease: "Nobody yet",
    ownerClaimed: (title: string) => `You're booking ${title}`,
    ownerHanded: (name: string) => `${name} is booking it now`,
    ownerReleased: "Back to nobody yet",
    mine: "Mine",
    eachBooksOwn: "Each books their own",
    nobodyYet: "Nobody has claimed this yet",
    /** To book sheet (issue #76): who the booking is meant to cover, before it is booked. */
    partyAll: "For everyone on it",
    partyFor: (names: string[]) => `For ${names.join(" & ")}`,
    partyChange: "Change who's going",
    partyHeading: "Who's going?",
    partyHint: "We expect a booking for just these people. A forwarded confirmation is checked against them, and anyone without a ticket stays on the list.",
    partyReset: "Back to everyone on it",
    partySaved: (names: string[]) => `Booking for ${names.join(" & ")}`,
  },

  /** The one sentence each money page opens with (lib/money-statement.ts, D.9). `about`: the rates behind it are not today's. */
  statement: {
    budget: {
      noTarget: (amount: string, about: boolean) => `We expect to spend ${about ? "about " : ""}${amount} each.`,
      under: (amount: string, by: string, target: string, about: boolean) => `We expect to spend ${about ? "about " : ""}${amount} each, ${by} under our target of ${target}.`,
      over: (amount: string, by: string, target: string, about: boolean) => `We expect to spend ${about ? "about " : ""}${amount} each, ${by} over our target of ${target}.`,
      on: (amount: string, about: boolean) => `We expect to spend ${about ? "about " : ""}${amount} each, right on our target.`,
    },
    /** How firm the number is, said once in plain words. */
    firmness: {
      none: "None of it is booked yet: it's all our guess so far.",
      allBooked: "All of it is booked.",
      allFound: "Every price in it is one someone found, but none of it is booked yet.",
      /** "US$300 of it is booked and US$200 is a price someone found; the rest is our guess so far." */
      parts: (p: { booked?: string; found?: string; rest: boolean }) =>
        `${p.booked && p.found ? `${p.booked} of it is booked and ${p.found} is a price someone found` : p.booked ? `${p.booked} of it is booked` : `${p.found} of it is a price someone found`}${p.rest ? "; the rest is our guess so far." : "."}`,
    },
    spend: {
      nothing: "Nothing is logged yet, so nobody owes anybody.",
      square: "You're all square: you don't owe anyone and nobody owes you.",
      /** Q.3: a spend has no amount yet in any currency (saved on a phone before any exchange rate arrived). Never "all square". */
      unavailable: "Who owes whom can't be worked out yet: a spend has no exchange rate. It will show once the rates arrive.",
      oweOne: (who: string, amount: string, about: boolean) => `You owe ${who} ${about ? "about " : ""}${amount}.`,
      owedOne: (who: string, amount: string, about: boolean) => `${who} owes you ${about ? "about " : ""}${amount}.`,
      /** "You owe US$60.00 in all: US$40.00 to Casey and US$20.00 to Blair." */
      oweMany: (total: string, list: string, about: boolean) => `You owe ${about ? "about " : ""}${total} in all: ${list}.`,
      owedMany: (total: string, list: string, about: boolean) => `You're owed ${about ? "about " : ""}${total} in all: ${list}.`,
      toWhom: (amount: string, who: string) => `${amount} to ${who}`,
      fromWhom: (amount: string, who: string) => `${amount} from ${who}`,
    },
  },

  /** Money dashboards (/budget, /spend) */
  dash: {
    /** How firm a price is, in the chart's legend and on each cost. */
    firm: { booked: "Booked", quoted: "Price found", estimate: "Our guess" } as Record<"booked" | "quoted" | "estimate", string>,
    clearFilter: (label: string): string => `Show everything, not just ${label}`,
    tapToFilter: "Choose a bar to see its costs",
    notCounted: "Not in the target",
    group: "group",
    groupAmount: (amount: string): string => `${amount} group`,
    /** The Budget's figures, under its opening sentence */
    expectedEach: "Expected, each",
    targetEach: "Our target, each",
    expectedGroup: "Expected, for the whole group",
    paidSoFar: "Paid so far",
    /** Under it, in another currency than the trip's: why Spend shows a slightly different figure for the same money. */
    paidToday: "At today's rate. Spend uses the rate on each day.",
    paidSub: (n: number): string => `${n} ${n === 1 ? "payment" : "payments"}, for the whole group`,
    /** Booked at a known price, not paid yet (hotels paid at check-in) */
    toPayRow: (n: number): string => `Booked, still to pay (${n})`,
    everyCost: "Every cost, per person",
    // Spend
    /** Everything all of us spent: shared costs and each person's own (their own flight, ticket or room). */
    spentTogether: "Everyone's spending",
    spentTogetherSub: "shared and personal",
    perPerson: "Per person, on average",
    /** What I spent: my part of everything shared plus my own costs (splits differ, so it isn't the even average) */
    yourShare: "Your part of it",
    youPaid: "What you paid",
    settleUp: "Settle up",
    allSpends: "All spends",
    dayTip: (day: string, amount: string): string => `${day}: ${amount}`,
    // Spend: cost by day, its filters, and Settle up
    costByDay: "Cost by day",
    whose: "Whose costs",
    everyone: "Everyone",
    /** Under the chart's total: "A$717 a day over 14 days" */
    perDayOver: (amount: string, n: number): string => `${amount} a day over ${n} ${n === 1 ? "day" : "days"}`,
    dayHint: "Tap a day to see what it cost.",
    /** Why a hotel paid in October shows on the nights of the stay */
    dayPlacement: "Each cost sits on the day it was for, not the day it was paid. A hotel is spread over its nights; a flight or train sits on the day of travel.",
    byCategory: "By category",
    /** The chart's one colour for food, taxis, tickets, shopping and the rest */
    dayToDay: "Day to day",
    tapCategory: "Tap a category to see only that.",
    clearFilters: "Clear filters",
    noneMatch: "Nothing matches these filters.",
    showAllRows: (n: number): string => `Show all ${n}`,
    showFewerRows: "Show fewer",
    /** A row showing part of a cost (one night, or one person's part): "of A$985.72" */
    partOf: (full: string): string => `of ${full}`,
    overNights: (n: number): string => `${n} ${n === 1 ? "night" : "nights"}`,
    overDays: (n: number): string => `over ${n} days`,
    youPay: (to: string): string => `You pay ${to}`,
    paysYou: (from: string): string => `${from} pays you`,
    pays: (from: string, to: string): string => `${from} pays ${to}`,
    markPaidHint: "Tap once the money has been sent.",
    everyoneSquare: "Everyone is square. Nobody owes anything.",
    /** Q.3: in place of the payments when a spend has no amount in any currency yet. */
    settleUnavailable: "Settle up can't be worked out yet: a spend has no exchange rate. It will show once the rates arrive.",
    aboutAmounts: "How amounts are worked out",
    howWorked: "How this is worked out",
    howWorkedBody:
      "Paid is what each person paid themselves. Cost is their part of everything: an even split of whatever they shared, plus anything that was just for them. Paid more than your cost and you get the difference back; paid less and you owe it.",
    /**
     * Why a debt between the viewer and one other person isn't a payment in Settle up. `iOwe`: the viewer owes
     * `other`; `paidBack`: some of it has already been paid back, so the two amounts alone don't give `amount`.
     */
    pairExplain: (p: { other: string; theyPaid: string; iPaid: string; amount: string; iOwe: boolean; paidBack: boolean }): string =>
      `Between you and ${p.other}: ${p.other} paid ${p.theyPaid} of your costs and you paid ${p.iPaid} of ${p.other}'s${p.paidBack ? ". Counting what's been paid back, " : ", so "}${p.iOwe ? `you owe ${p.other} ${p.amount}` : `${p.other} owes you ${p.amount}`}.`,
    pairFolded: "You don't settle that separately. It's folded into the payments above, which square everyone with the fewest transfers.",
    colPaid: "Paid",
    colCost: "Cost",
    getsBack: (amount: string): string => `gets back ${amount}`,
    owesAmount: (amount: string): string => `owes ${amount}`,
    isSquare: "square",
    afterPayback: "Balances already count money that's been paid back.",
  },

  budget: {
    noCosts: "No costs yet",
    noCostsBody: "The trip owner adds cost estimates as the plan firms up.",
    notes: "Notes",
    nothingSpent: "Nothing yet",
    /** `rates`: "1 XAB = 4.65 XLC, 1 XBC = 6.6 XLC", one for each of the trip's currencies that has a rate. */
    planningRates: (asOf: string | undefined, rates: string) => `Planning rates${asOf ? ` (ECB, ${asOf})` : ""}: ${rates}.`,
    /** Above the figures when the rates are not today's (D.1): the date is said in words. */
    ratesOld: (date: string) => `Using exchange rates from ${date}. The figures are approximate until newer rates arrive.`,
    ratesFallback: (date: string) => `No current exchange rates yet, so these figures use the last ones the app has, from ${date}, and may be off. They update when you have signal.`,
    ratesNone: (local: string) => `No exchange rates yet, so prices show in ${local} only. They update when you have signal.`,
    paidRate: "Anything already paid uses the rate on the day it was paid.",
    groupBy: "Group by",
    category: "Category",
    city: "City",
    whereItGoes: "Where it goes",
    noLines: "No lines match",
    est: (amount: string) => `est ${amount}`,
    bookedBy: (who: string) => `Booked by ${who}`,
    /** A line booked for some of its travelers: "Booked for 1 of 3" */
    partlyBooked: (covered: number, of: number) => `Booked for ${covered} of ${of}`,
    /** Everyone booked, but a booking has no cost yet */
    coverageUnknown: "Booked, who it covers not given",
    costMissing: "Booked, cost not reported",
    balanceOwing: "Booked, balance owing",
    /** Booked, nothing paid yet: paid at check-in or on the day */
    payOnArrival: "Booked, pay on arrival",
    /** "€790 to pay" on a cost row */
    toPayPart: (amount: string) => `${amount} to pay`,
    balanceEstimated: "Deposit paid, balance estimated",
    /** What's been paid on a partly booked line: "€1,000 paid" */
    paidPart: (amount: string) => `${amount} paid`,
    quoteFrom: (who: string) => `Price quote from ${who}`,
    quoted: (date?: string) => `Price found${date ? ` ${date}` : ""}`,
    nothingToChart: "Nothing to chart.",
    wholeTrip: "Whole trip",
    /** budget.csv categories (data ids stay English). */
    categories: {
      flights: "Flights",
      lodging: "Lodging",
      food: "Food",
      transport: "Transport",
      activities: "Activities",
      connectivity: "Connectivity",
      insurance: "Insurance",
      visa: "Visa",
      misc: "Misc",
      other: "Other",
    } as Record<string, string>,
  },

  /** Bookings paid later (hotels paid at check-in) and deposits' balances: expected, not spent */
  toPay: {
    title: "Still to pay",
    hint: "Booked at a known price, paid later. Not in Settle up until someone marks it paid.",
    /** "€790 expected" */
    expected: (amount: string) => `${amount} expected`,
    /** A deposit's balance: "€700 still to pay" */
    balance: (amount: string) => `${amount} still to pay`,
    atCheckIn: (date: string) => `Pay at check-in, ${date}`,
    /** Its own due day, not the item's: "Pay by Fri 5 Feb" */
    payBy: (date: string) => `Pay by ${date}`,
    onDay: (date: string) => `Pay on ${date}`,
    later: "Pay later",
    /** Who is expected to pay: "Alex pays" */
    payer: (name: string) => `${name} pays`,
    paid: "Paid",
    /** Today's prompt: "Paid The Rest? €790" */
    ask: (item: string, amount: string) => `Paid ${item}? ${amount}`,
    summary: (amount: string, n: number) => `${amount} still to pay · ${n} ${n === 1 ? "booking" : "bookings"}`,
    paidSoFar: (amount: string) => `${amount} paid`,
    next: (item: string, when: string) => `Next: ${item}. ${when}`,
    dialogTitle: "Mark as paid",
    dialogIntro: (amount: string) => `${amount} expected. Enter what was actually paid: it can differ (a card fee, the minibar).`,
    amount: "Amount paid",
    amountError: "How much was paid? Just the number.",
    whoPaid: "Who paid",
    paidOn: "Paid on",
    saved: "Marked paid. It now counts in Spend.",
    /** Day page chip on a booked stop */
    dayChip: (amount: string) => `${amount} to pay`,
  },

  spend: {
    categories: {
      food: "Food",
      transport: "Taxis & local transport",
      flights: "Flights",
      trains: "Trains",
      lodging: "Hotel",
      tickets: "Tickets",
      shopping: "Shopping",
      other: "Other",
    } as Record<string, string>,
    /** "split 3 ways", "for Blair", "split Alex and Casey" */
    splitWays: (n: number) => `split ${n} ways`,
    forOne: (name: string) => `for ${name}`,
    splitBetween: (names: string) => `split ${names}`,
    /** A settle-up payment's description. It's saved in English (data) and shown in the viewer's language. */
    paidBack: (from: string, to: string) => `${from} paid ${to} back`,
    markedPaid: "Marked as paid.",
    addSpend: "Add a spend",
    markPaid: "Mark as paid",
    noSpendsBody: "Paid for a taxi, a meal or tickets for everyone? Add it here and the app works out who owes whom.",
    paid: (who: string, split: string) => `${who} paid · ${split}`,
    notSynced: "Not sent yet",
    /** Beside "Not sent yet" on a spend in another currency: its rate is locked once it is sent */
    todaysRate: "at today's rate for now",
    /** A spend that comes from a booking (edited on the Bookings page) */
    fromBooking: "Booking",
    /** A booking's row on Spend opens the booking's own form: it's changed there, not here */
    editTheBooking: "Edit the booking",
    /** A typed-in spend that looks like a booking that's already counted */
    twinOfBooking: "Its booking already counts this. Delete one so it isn't counted twice.",
    /** Queued spends the server refused (kept on the phone). */
    failedTitle: "Couldn't sync",
    failedBody: "These didn't save. They stay on this phone until you choose what to do with each one.",
    failedDeletion: (what: string) => `Delete “${what}”`,
    /** Another device changed or deleted this spend first. */
    conflictChanged: "Someone changed this on another device. Your edit hasn't been saved.",
    conflictDeleted: "Someone deleted this on another device. Your edit hasn't been saved.",
    conflictUseLatest: "Use the latest",
    conflictApplyMine: "Keep my edit",
    conflictKeepDeleted: "Leave it deleted",
    /** "Did you pay for …?": someone recorded what their part of a plan item cost, and you haven't (lib/spend-prompts.ts). */
    prompts: {
      title: "Did you pay for these?",
      question: (item: string) => `Did you pay for ${item}?`,
      /** "Alex paid A$338" */
      paidBy: (who: string, amount: string) => `${who} paid ${amount}`,
      addMine: "Add my spend",
      covered: "Someone else paid",
      skip: "Not doing this",
      showAll: (n: number) => `Show all (${n})`,
      showFewer: "Show fewer",
      hidden: (n: number) => `${n} hidden`,
      /** When every prompt is hidden: the one line left on Spend. */
      hiddenAlone: (n: number) => `${n} hidden ${n === 1 ? "question" : "questions"} about what you paid`,
      bringBack: "Bring back",
      hidCovered: "Hidden: someone else paid.",
      hidSkip: "Hidden: you're not doing this.",
      /** Under the amount in the form: what the other person paid, as a guide. */
      hint: (who: string, amount: string) => `${who} paid ${amount}.`,
      /** The plan item a spend is for, in the form */
      linkedTo: (item: string) => `For ${item}`,
      unlink: "Unlink",
    },
    conflictRestore: "Save mine as new",
    /** Where a cancelled booking's money stands */
    refunds: {
      none: "paid, no refund recorded",
      received: (amount: string) => `${amount} refunded`,
      pending: (amount: string) => `refund of ${amount} pending. Still counted as paid`,
      partly: (received: string, pending: string) => `${received} refunded, ${pending} pending`,
    },
    discard: "Discard",
    onCard: (amount: string) => `${amount} on card`,
    /** Today's rate, for reference only (amounts use each spend's own date). `asOf` is the ECB day, when there is one. */
    shownIn: (cur: string, rate: number, asOf?: string) => `Today's rate, for reference: 1 ${cur} = ${tripSettings().money.localSymbol}${rate.toFixed(4)}${asOf ? ` (ECB, ${asOf})` : ""}.`,
    /**
     * Q.3: the viewer picked a currency some spend has no rate for on its own day (it was added to the trip later), so the figures are
     * in the trip's own currency instead: what was locked, not a guess.
     */
    shownInOwn: (own: string, asked: string) => `Shown in ${own}: some spends are from before ${asked} was added to the trip, so they have no ${asked} rate for their day.`,
    /** Only when the spends are in more than one currency */
    rateNote:
      "Amounts are converted at the rate on each spend's date (ECB, or your card's rate if you added it). Paying back in one currency can leave a small difference in another.",
    /** Under the amount in the spend sheet: what the page shows for it, and the rates used */
    shownAs: (amount: string, rates: string) => `Shown as ${amount} · ${rates}`,
    // Spend dialog
    amountExample: "86 or 12.50",
    whatForError: "What was it for? e.g. Pies at Fairview Bakehouse.",
    pickOne: "Pick at least one person.",
    saved: "Saved.",
    added: "Added.",
    payment: "Payment",
    editSpend: "Edit spend",
    deleteSpend: "Delete spend",
    deleted: "Spend deleted",
    amount: "Amount",
    statementPlaceholder: "From your statement or bank app",
    cardRate: (rate: string) => `Card rate: ${rate}`,
    cardOptional: "Optional. Locks this spend to your card's real rate, fees included.",
    addCard: "Add what your card charged",
    whatFor: "What for",
    whatForPlaceholder: "e.g. Petrol in Baytown",
    kind: "Kind",
    paidBy: "Paid by",
    me: (name: string) => `${name} (me)`,
    splitBetweenLabel: "Split between",
    date: "Date",
    onlyThem: (a: string, b: string) => `Only ${a} or ${b} can change this one.`,
    signInFirst: "Open the app once while online to sign in, then spends save even offline.",
    splitUneven: "split unevenly",
    descriptionOptional: "What for (optional)",
    /** Split editor */
    splitMode: {
      label: "How to split",
      even: "Split evenly",
      justMe: "Just me",
      amounts: "Set amounts",
      partOf: (name: string) => `${name}'s part`,
      left: (amount: string) => `${amount} left to assign`,
      over: (amount: string) => `${amount} too much`,
      addsUp: "Adds up",
      mustAdd: "The amounts have to add up to the total.",
      meOnly: "Only you share this one. Nobody owes you.",
    },
    /** "Paid": the one-field form from a stop, and Spend's quick add */
    quick: {
      paid: "Paid",
      title: "What did you pay?",
      summary: (what: string, kind: string, split: string) => `${what} · ${kind} · ${split}`,
      change: "Change",
      done: "Done",
      saved: (amount: string, what: string) => `Saved ${amount} for ${what}`,
      recent: "Used before in this city",
      receiptLater: "Receipt photos aren't kept with spends yet.",
    },
    /** On a trip day: stops done or booked today with no cost yet */
    today: {
      title: "Add what you paid",
      ask: (item: string) => `What did ${item} cost you?`,
      add: "Add what you paid",
      notNeeded: "Nothing to add",
    },
  },
};
