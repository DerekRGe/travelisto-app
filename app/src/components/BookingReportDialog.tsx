import clsx from "clsx";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { locale, t } from "@/i18n";
import { tripToday } from "@/lib/dates";
import { expectedParty, itemTravelers, reportTravelers, stillToBook } from "@/lib/booked";
import { useContent } from "@/lib/content";
import { useFxFor } from "@/lib/fx";
import { noAssistant } from "@/lib/assistant";
import { isConflict, newClientKey, usePeople } from "@/lib/people";
import { ATTACHMENT_MAX_BYTES, ATTACHMENT_TYPES, type BookingReport, type FxCurrency } from "@/shared/api";
import { deadlineParts } from "@/shared/deadline";
import { isInferredSharedPayment, mayCorrectPaymentMoney, payerOf } from "@/shared/payments";
import { locked, lockFx, rateLabel } from "@/shared/fx";
import { useConfirmFocus } from "@/lib/confirm-focus";
import { useDraft } from "@/lib/drafts";
import { toast } from "@/lib/toast";
import { Copy, Mail, Paperclip, Trash2, X } from "lucide-react";
import { Disclosure } from "./Disclosure";
import { Segmented } from "./ui/Segmented";
import { addDays } from "@/lib/dates";
import { isPayLater } from "@/shared/to-pay";
import { copyAddress, useForwardedEmails } from "./collab/ForwardedEmails";
import { DETAILS_TO_COME } from "@/shared/booking-placeholder";
import { Dialog, DialogCancel, focusInvalid, useDirtyForm } from "./Dialog";
import { ErrorSummary } from "./ErrorSummary";
import { cardCurrency, enterableCurrencies, tripSettings } from "@/shared/trip-settings";
import { nameOfToken, rosterTokens, tokenOf } from "@/lib/roster";
import { paymentsByPerson } from "@/lib/spend";
import { resolveToken, useSpendPeople } from "@/lib/spend-people";
import { iconOnly } from "@/components/ui/iconOnly";

/** Saved as they are (English); the chips show their t.money.sources label. */
const PROVIDERS = ["Booking.com", "Airline direct", "Hotel direct", "Other"] as const;
type ProviderChip = (typeof PROVIDERS)[number];
/** Zones a cutoff is usually given in: the trip's, and the travelers' homes. */
/** The time zones a cancellation cutoff can be given in: the trip's own, this device's, and UTC. */
const cutoffZones = () => [tripSettings().timeZone, Intl.DateTimeFormat().resolvedOptions().timeZone, "UTC"];
/** The trip's zone reads as its country; any other as its city ("America/Los_Angeles" -> "Los Angeles"). */
const zoneName = (z: string) => (z === tripSettings().timeZone ? tripSettings().country : z === "UTC" ? z : (z.split("/").pop() ?? z).replace(/_/g, " "));

/** The day an item happens (a hotel's check-in, else its date): a pay-later booking's default due day. */
const itemDayOf = (data: ReturnType<typeof useContent>["data"], id: string): string | undefined => {
  for (const rows of [data?.hotels, data?.experiences, data?.restaurants, data?.transport] as ({ id: string; check_in?: string; date?: string }[] | undefined)[]) {
    const row = rows?.find((r) => r.id === id);
    if (row) return row.check_in || row.date || undefined;
  }
  return undefined;
};

const chipFor = (p?: string): { chip: ProviderChip | null; other: string } => {
  if (!p || p === DETAILS_TO_COME) return { chip: null, other: "" };
  const hit = PROVIDERS.find((c) => c !== "Other" && c.toLowerCase() === p.trim().toLowerCase());
  return hit ? { chip: hit, other: "" } : { chip: "Other", other: p };
};

/**
 * "I booked this": records a booking report (who it's booked with, confirmation #,
 * cost, notes) for an item. It stays in the app database; nothing is copied into the repo.
 * Needs at least a provider or a confirmation number. Never ask for card details.
 *
 *   const [open, setOpen] = useState(false);
 *   <BookingReportDialog open={open} onClose={() => setOpen(false)} targetId={exp.id} itemName="Hillgate driver" defaultCost={1200} />
 *
 * With `editing`, it corrects that booking in place, or cancels it (kept as history, no longer counted).
 * Paid / Pay later: a booking paid at check-in or on the day saves its expected amount as a deposit of 0 with that
 * full price (src/shared/to-pay.ts), and who will pay as `paid_by`. Nothing is counted as spent until it's marked paid.
 */
export function BookingReportDialog({
  open,
  onClose,
  targetId,
  itemName,
  defaultProvider,
  defaultCost,
  defaultCurrency = tripSettings().money.localCurrency,
  editing,
}: {
  open: boolean;
  onClose: () => void;
  targetId: string;
  itemName: string;
  defaultProvider?: string;
  defaultCost?: number;
  defaultCurrency?: string;
  /** An existing booking to correct or cancel */
  editing?: BookingReport;
}) {
  const people = usePeople();
  const spendPeople = useSpendPeople(people.roster ?? [], { id: people.myId ?? null, name: people.myName });
  // The payer is held as an account id (roadmap 3.16): the one chosen is who the server is told, whatever names two people share.
  const payerToken = (b: { paid_by_id?: string | null } & Parameters<typeof payerOf>[0]) => b.paid_by_id ?? resolveToken(payerOf(b), spendPeople.roster);
  const uid = useId();
  const formId = `${uid}-form`;
  const [chip, setChip] = useState<ProviderChip | null>(null);
  const [other, setOther] = useState("");
  const [ref, setRef] = useState("");
  const [cost, setCost] = useState("");
  const [paymentChoice, setPaymentChoice] = useState("new");
  const chosePayment = useRef(false);
  const [isDeposit, setIsDeposit] = useState(false);
  // "Pay later": `cost` holds the expected amount, saved as total_cost with nothing paid.
  const [payMode, setPayMode] = useState<"paid" | "later">("paid");
  const later = payMode === "later";
  // Pay later: when it's due. Starts on the item's day (a hotel's check-in); a different day is saved as due_on.
  const [dueOn, setDueOn] = useState("");
  const [totalCost, setTotalCost] = useState("");
  const [currency, setCurrency] = useState(defaultCurrency);
  // Who paid: the person reporting it unless they pick someone else ("booked it on Blair's card").
  const [paidBy, setPaidBy] = useState("");
  const [notes, setNotes] = useState("");
  const [paidOn, setPaidOn] = useState(tripToday());
  const [cancelBy, setCancelBy] = useState("");
  // M10: the exact cutoff time and its zone, only when the booking states one (never guessed).
  const [cancelTime, setCancelTime] = useState("");
  const [cancelTz, setCancelTz] = useState<string>(tripSettings().timeZone);
  const [charged, setCharged] = useState("");
  const [chargedCur, setChargedCur] = useState<FxCurrency>(() => cardCurrency());
  const [errors, setErrors] = useState<{ who?: string; cost?: string; totalCost?: string; charged?: string; forWhom?: string; payment?: string }>({});
  // A leg several of us take is often booked one person at a time (each buys their own flight).
  const { data } = useContent();
  const leg = data?.transport.find((l) => l.id === targetId);
  const itemDay = itemDayOf(data, targetId);
  // Hotels, tours and tables are for everyone, but may be booked a room at a time: ask too, so the budget knows.
  // People are account ids here (two members may share a name); the chips show names. The `travelers` sent is the ids, comma separated, which the server takes as it takes names.
  const eligible = leg ? itemTravelers(leg, rosterTokens()) : rosterTokens();
  // Issue #76: the people the item is meant for (src/shared/booked.ts expectedParty), where a traveler narrowed it before booking. The
  // chips still offer everyone eligible: a booking may cover someone outside that party, and it says exactly who.
  const savedParty = people.state?.booking_parties?.find((p) => p.item_id === targetId)?.traveler_ids;
  const expected = expectedParty(leg, rosterTokens(), savedParty);
  const party = [...eligible, ...expected.filter((n) => !eligible.includes(n))];
  const narrowed = expected.length !== party.length;
  const [forWhom, setForWhom] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  // G1: a screenshot or PDF picked here is stored as the booking's ticket when it's saved.
  const [files, setFiles] = useState<File[]>([]);
  const [fileError, setFileError] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const forward = useForwardedEmails();
  const filesEnabled = !!people.state?.triage?.files_enabled && !editing;
  // "More details" stays closed until something in it needs attention (a bumped key reopens it).
  const [moreKey, setMoreKey] = useState(0);
  // Reopening "More details" remounts its fields, so a field in there is focused once the new one exists.
  const focusAfterReopen = useRef<(() => HTMLElement | null | undefined) | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs after each reopen (a new moreKey), when the remounted field exists
  useEffect(() => {
    const target = focusAfterReopen.current;
    focusAfterReopen.current = null;
    if (target) focusInvalid(target());
  }, [moreKey]);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [conflict, setConflict] = useState(false);
  // One key per opening: tapping Save again after a dropped connection can't save it twice.
  const clientKey = useRef(newClientKey());
  const otherRef = useRef<HTMLInputElement>(null);
  const refRef = useRef<HTMLInputElement>(null);
  const costRef = useRef<HTMLInputElement>(null);
  const forWhomRef = useRef<HTMLDivElement>(null);
  const totalCostRef = useRef<HTMLInputElement>(null);
  const chargedRef = useRef<HTMLInputElement>(null);
  const { dirty, markClean } = useDirtyForm([chip, other, ref, cost, payMode, dueOn, paidBy, isDeposit, totalCost, currency, notes, paidOn, cancelBy, cancelTime, cancelTz, charged, chargedCur, paymentChoice, [...forWhom].sort()]);
  // Failed submits with more than one problem; a new number refocuses the summary.
  const [attempt, setAttempt] = useState(0);
  const cancelFocus = useConfirmFocus(confirmCancel);
  // Deliberately not the confirmation number or the notes (free text that can hold a code or PIN): those stay off the phone.
  const draft = useDraft(
    `booking:${editing?.id ?? `new:${targetId}`}`,
    { chip, other, cost, payMode, dueOn, paidBy, isDeposit, totalCost, currency, paidOn, cancelBy, cancelTime, cancelTz, charged, chargedCur, forWhom },
    { enabled: open, dirty },
  );

  // Fresh form every time it opens.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset only when it opens, not when bookings or the plan reload
  useEffect(() => {
    if (!open) return;
    clientKey.current = newClientKey();
    chosePayment.current = false;
    setPaymentChoice(editing ? "keep" : "new");
    setConfirmCancel(false);
    setFiles([]);
    setFileError("");
    setMoreKey(0);
    setConflict(false);
    setErrors({});
    setAttempt(0);
    markClean();
    const restoreDraft = () => {
      const d = draft.load();
      if (!d) return;
      setChip(d.chip);
      setOther(d.other);
      setCost(d.cost);
      if (d.payMode) setPayMode(d.payMode);
      if (d.dueOn) setDueOn(d.dueOn);
      if (d.paidBy) setPaidBy(d.paidBy);
      setIsDeposit(d.isDeposit);
      setTotalCost(d.totalCost);
      setCurrency(d.currency);
      setPaidOn(d.paidOn);
      setCancelBy(d.cancelBy);
      setCancelTime(d.cancelTime);
      setCancelTz(d.cancelTz);
      setCharged(d.charged);
      setChargedCur(d.chargedCur);
      setForWhom(d.forWhom.filter((n) => party.includes(n)));
      toast(t.common.draftRestored);
    };
    if (editing) {
      const d = chipFor(editing.provider ?? undefined);
      setChip(d.chip);
      setOther(d.other);
      setRef(editing.confirmation_ref ?? "");
      const owing = isPayLater(editing);
      setPayMode(owing ? "later" : "paid");
      setDueOn(editing.due_on ?? itemDay ?? "");
      setCost(owing ? String(editing.total_cost) : editing.cost != null ? String(editing.cost) : "");
      setPaidBy(payerToken(editing));
      setIsDeposit(!owing && Boolean(editing.is_deposit));
      setTotalCost(!owing && editing.total_cost != null ? String(editing.total_cost) : "");
      setCurrency(editing.currency ?? defaultCurrency);
      setNotes(editing.notes ?? "");
      setPaidOn(editing.paid_on ?? tripToday());
      setCancelBy(editing.cancel_by ?? "");
      const exact = editing.cancel_at && editing.cancel_tz ? deadlineParts(editing.cancel_at, editing.cancel_tz) : undefined;
      setCancelTime(exact?.time ?? "");
      setCancelTz(editing.cancel_tz ?? tripSettings().timeZone);
      setCharged(editing.charged_amount != null ? String(editing.charged_amount) : "");
      setChargedCur(editing.charged_currency ?? cardCurrency(editing.currency ?? defaultCurrency));
      setForWhom(party.length ? reportTravelers(editing, expected).filter((n) => party.includes(n)) : []);
      restoreDraft();
      return;
    }
    const d = chipFor(defaultProvider);
    setChip(d.chip);
    setOther(d.other);
    setRef("");
    setCost(defaultCost != null ? String(defaultCost) : "");
    setPayMode("paid");
    setDueOn(itemDay ?? "");
    setPaidBy(spendPeople.meToken);
    setIsDeposit(false);
    setTotalCost("");
    setCurrency(defaultCurrency);
    setNotes("");
    setPaidOn(tripToday());
    setCancelBy("");
    setCancelTime("");
    setCancelTz(tripSettings().timeZone);
    setCharged("");
    setChargedCur(cardCurrency(defaultCurrency));
    // Flights: just me (if I'm on it and haven't booked yet); anything else: everyone still to book.
    // Who is still to book among the people the item is meant for (a party a traveler saved, else everyone it is for).
    const left = stillToBook(expected, people.bookingsFor(targetId));
    const me = tokenOf(people.me);
    setForWhom(leg?.kind === "flight" && me && left.includes(me) ? [me] : left.length ? left : expected);
    restoreDraft();
  }, [open, defaultProvider, defaultCost, defaultCurrency, editing?.id]);

  const cancelIt = async () => {
    if (!editing || busy) return;
    setBusy(true);
    try {
      await people.cancelBooking(editing.id);
      draft.clear();
      toast.success(t.money.bookings.cancelledToast);
      onClose();
    } catch {
      /* friendly toast shown by usePeople */
    } finally {
      setBusy(false);
    }
  };

  const provider = chip === "Other" ? other.trim() : (chip ?? "");
  // Anyone on the trip can have paid, not only the people this item is for.
  const payers = [...new Set([...spendPeople.tokens, ...(paidBy && !spendPeople.tokens.includes(paidBy) ? [paidBy] : [])])];
  // The payments are grouped by account id (roadmap 3.16): two people with one display name never share a payment. Their payer is shown by name.
  const existingPayments = paymentsByPerson([...(people.state?.bookings ?? []), ...(people.state?.closed_bookings ?? [])], people.state?.refunds, (id) => data?.transport.find((l) => l.id === id));
  const payerName = (token: string) => spendPeople.label(token);
  const selectedPayment = existingPayments.find((p) => p.id === paymentChoice);
  const currentPayment = editing ? existingPayments.find((p) => p.reports.some((r) => r.id === editing.id)) : undefined;
  const sharedMoneyLocked = Boolean(editing && currentPayment && paymentChoice === "keep" && !mayCorrectPaymentMoney(currentPayment, editing.id));
  const legacyIdentityLocked = Boolean(editing && currentPayment && paymentChoice === "keep" && isInferredSharedPayment(currentPayment));
  const refundHistory = Boolean(currentPayment && currentPayment.received_local + currentPayment.pending_local > 0);
  const matchingPayment = existingPayments.some((p) => p.reports.some((r) => ref.trim() && r.confirmation_ref?.trim().toLowerCase() === ref.trim().toLowerCase() && (r.provider ?? "").trim().toLowerCase() === provider.toLowerCase()));
  useEffect(() => {
    if (!editing && !chosePayment.current) setPaymentChoice(matchingPayment ? "" : "new");
  }, [matchingPayment, editing]);
  const choosePayment = (choice: string) => {
    chosePayment.current = true;
    setPaymentChoice(choice);
    setErrors((e) => ({ ...e, payment: undefined }));
    const payment = existingPayments.find((p) => p.id === choice);
    if (payment) {
      setCost(String(payment.amount ?? ""));
      setCurrency(payment.currency ?? defaultCurrency);
      setPaidOn(payment.date);
      // A payment has one payer: a report that repeats it repeats who paid.
      setPaidBy(payment.payer);
      setIsDeposit(Boolean(payment.reports[0].is_deposit));
      setTotalCost(payment.reports[0].total_cost != null ? String(payment.reports[0].total_cost) : "");
      setCharged("");
    } else if (choice === "keep" && editing) {
      const originalProvider = chipFor(editing.provider ?? undefined);
      setChip(originalProvider.chip);
      setOther(originalProvider.other);
      setRef(editing.confirmation_ref ?? "");
      setForWhom(party.length ? reportTravelers(editing, expected).filter((n) => party.includes(n)) : []);
      const owing = isPayLater(editing);
      setPayMode(owing ? "later" : "paid");
      setDueOn(editing.due_on ?? itemDay ?? "");
      setCost(owing ? String(editing.total_cost) : editing.cost != null ? String(editing.cost) : "");
      setCurrency(editing.currency ?? defaultCurrency);
      setPaidBy(payerToken(editing));
      setPaidOn(editing.paid_on ?? tripToday());
      setIsDeposit(!owing && Boolean(editing.is_deposit));
      setTotalCost(!owing && editing.total_cost != null ? String(editing.total_cost) : "");
      setCharged(editing.charged_amount != null ? String(editing.charged_amount) : "");
      setChargedCur(editing.charged_currency ?? cardCurrency(editing.currency ?? defaultCurrency));
    }
  };

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (busy) return;
    const confirmation = ref.trim();
    const costRaw = cost.trim();
    const costNum = costRaw ? Number(costRaw.replace(/[, ]/g, "")) : undefined;
    const totalNum = totalCost.trim() ? Number(totalCost.replace(/[, ]/g, "")) : undefined;
    // The card field only shows once there's an amount: a value left behind in it can't block the save.
    const chargedNum = !later && costRaw && charged.trim() ? Number(charged.replace(/[, $]/g, "")) : undefined;
    const next: typeof errors = {};
    if (!editing && costRaw && !later && !paymentChoice) next.payment = t.money.bookings.pickPayment;
    if (chargedNum !== undefined && !(Number.isFinite(chargedNum) && chargedNum > 0)) next.charged = t.money.cardNumberOnly("412.80");
    else if (chargedNum !== undefined && chargedCur === currency) next.charged = t.money.pickCardCurrency(currency);
    if (!provider && !confirmation && !files.length) next.who = chip === "Other" ? t.money.bookings.otherWho : t.money.bookings.pickWho;
    if (costRaw && !(Number.isFinite(costNum) && (costNum ?? 0) >= 0)) next.cost = t.money.justTheNumber("1200");
    if (later && !next.cost && !((costNum ?? 0) > 0)) next.cost = t.money.bookings.addExpectedFirst;
    if (!later && isDeposit && costNum === undefined) next.cost = t.money.bookings.addPaidFirst;
    if (!later && isDeposit && totalCost.trim() && (!(Number.isFinite(totalNum) && (totalNum ?? 0) >= 0) || (costNum !== undefined && (totalNum ?? 0) < costNum)))
      next.totalCost = t.money.bookings.totalAtLeastPaid;
    if (party.length > 1 && !forWhom.length) next.forWhom = t.money.bookings.pickSomeone;
    setErrors(next);
    const reopen = !!(next.payment || next.totalCost || next.charged || (next.who && chip === "Other"));
    if (reopen) setMoreKey((k) => k + 1);
    const problems = errorItems(next);
    setAttempt(problems.length > 1 ? (a) => a + 1 : 0);
    if (problems.length > 1) return;
    if (problems.length) {
      if (reopen) focusAfterReopen.current = problems[0].target;
      else focusInvalid(problems[0].target());
      return;
    }
    setBusy(true);
    try {
      const travelersVal =
        refundHistory || legacyIdentityLocked ? (editing?.traveler_ids?.join(", ") ?? editing?.travelers ?? undefined) : party.length > 1
          ? // Named exactly when it is not everyone, or the item's party was narrowed (so a later change to that party never moves this booking).
            forWhom.length < party.length || narrowed
            ? party.filter((n) => forWhom.includes(n)).join(", ")
            : leg
              ? undefined
              : "all"
          : // No picker (one traveler): an edit keeps whoever the booking already named.
            editing?.traveler_ids?.join(", ") || editing?.travelers || undefined;
      // A file with no reference yet: the booking is made as "Details to come" so the ticket isn't lost.
      const fileOnly = !editing && !!files.length && !provider && !confirmation && costNum === undefined;
      // Pay later: nothing paid (cost 0), the expected amount as the full price, its own payment.
      const paidNum = later ? 0 : costNum;
      const body = {
        target_id: editing?.target_id ?? targetId,
        ...(paidNum != null && paymentChoice !== "keep" ? { payment_id: selectedPayment && !later ? (selectedPayment.id.startsWith("pay:") ? selectedPayment.id.slice(4) : selectedPayment.id) : `new:${clientKey.current}` } : {}),
        provider: refundHistory || legacyIdentityLocked ? (editing?.provider ?? undefined) : provider || (!editing && files.length && !confirmation ? DETAILS_TO_COME : undefined),
        confirmation_ref: refundHistory || legacyIdentityLocked ? (editing?.confirmation_ref ?? undefined) : confirmation || undefined,
        cost: paidNum,
        // Only with an amount: without money nobody paid (pay later: who will pay). An edit with none keeps the stored payer.
        ...(paidNum != null && paidBy ? { paid_by: paidBy } : {}),
        is_deposit: later || isDeposit,
        total_cost: later ? costNum : isDeposit ? totalNum : undefined,
        // Its own due day only when it isn't the item's (null: the item's day, so it follows the plan if that moves).
        due_on: later && dueOn && dueOn !== itemDay ? dueOn : null,
        currency: paidNum != null ? currency : undefined,
        notes: notes.trim() || undefined,
        paid_on: paidOn,
        cancel_by: cancelBy || undefined,
        // The form has no policy editor; preserve it across a correction of other fields.
        cancel_policy: editing?.cancel_policy || undefined,
        ...(cancelBy && cancelTime ? { cancel_time: cancelTime, cancel_tz: cancelTz } : {}),
        // Everyone on a leg: left out (a leg's booking that names nobody covers the leg). Everyone on
        // anything else: "all", since a hotel booking that names nobody may be one of two rooms.
        travelers: travelersVal,
        ...(chargedNum !== undefined ? { charged_amount: Math.round(chargedNum * 100) / 100, charged_currency: chargedCur } : {}),
      };
      if (editing) await people.editBooking(editing.id, { ...body, ...(editing.version != null ? { expected_version: editing.version } : {}) });
      else {
        let rest = files;
        if (fileOnly) {
          // One request: the file and its booking land together, and a retry with the same key adds neither twice.
          await people.uploadFile(body.target_id, files[0], { newBooking: { clientKey: clientKey.current, travelers: travelersVal } });
          rest = files.slice(1);
        } else await people.reportBooking({ ...body, client_key: clientKey.current });
        for (const f of rest) await people.uploadFile(body.target_id, f).catch(() => toast.error(t.money.bookings.fileFailed(f.name)));
      }
      draft.clear();
      toast.success(editing ? t.money.bookings.updated : fileOnly ? t.money.bookings.fileOnlyNote : t.money.bookings.saved);
      onClose();
    } catch (err) {
      // Friendly toast shown by usePeople. A conflict here means it was already saved (a retry with other
      // details) or someone changed it meanwhile: say how to fix it instead of saving a second copy.
      if (isConflict(err)) setConflict(true);
    } finally {
      setBusy(false);
    }
  };

  // In the order they appear on screen.
  const errorItems = (e: typeof errors) =>
    [
      { message: e.forWhom, label: t.money.bookings.forWhom, target: () => forWhomRef.current?.querySelector("button") },
      { message: e.who, label: t.money.bookings.bookedWith, target: () => (chip === "Other" ? otherRef : refRef).current },
      { message: e.payment, label: t.money.bookings.paymentIdentity, target: () => document.getElementById(`${uid}-payment`) },
      { message: e.cost, label: t.money.bookings.amountPaid, target: () => costRef.current },
      { message: e.totalCost, label: t.money.bookings.totalCost, target: () => totalCostRef.current },
      { message: e.charged, label: t.money.yourCardCharged, target: () => chargedRef.current },
    ].flatMap((item) => (item.message ? [{ ...item, message: item.message }] : []));

  const whoErrId = `${uid}-who-err`;
  const costErrId = `${uid}-cost-err`;
  const chargedErrId = `${uid}-charged-err`;
  const totalCostErrId = `${uid}-total-cost-err`;
  const forWhomErrId = `${uid}-for-err`;

  // Preview of the rate the server locks for the payment day.
  const dayRates = useFxFor(paidOn);
  const costPreview = Number(cost.replace(/[, ]/g, ""));
  const chargedPreview = Number(charged.replace(/[, $]/g, ""));
  const lock = locked(
    cost.trim() && Number.isFinite(costPreview) && costPreview > 0
      ? lockFx(dayRates, costPreview, currency, chargedPreview > 0 && chargedCur !== currency ? { charged_amount: chargedPreview, charged_currency: chargedCur } : undefined)
      : undefined,
  );
  // The lock always holds the rate it was made with (lockFx), so the label is there; without one the note says nothing (Q.3).
  const lockLabel = lock && (lock.fx.card ? rateLabel(lock.fx.card, lock.fx, t.money.rateWords) : currency !== tripSettings().money.localCurrency ? rateLabel(currency, lock.fx, t.money.rateWords) : undefined);
  const rateNote = lock && lockLabel ? `≈ ${tripSettings().money.localSymbol}${Math.round(lock.local).toLocaleString(locale())} · ${lockLabel}` : undefined;

  return (
    <Dialog
      open={open}
      onClose={() => {
        draft.clear();
        onClose();
      }}
      dirty={dirty || draft.restored}
      title={editing ? t.money.bookings.editBooking : t.common.act.booked}
      footer={
        <>
          {editing &&
            (confirmCancel ? (
              <span className="mr-auto flex items-center gap-1">
                <button ref={cancelFocus.keepRef} type="button" onClick={() => setConfirmCancel(false)} disabled={busy} className="btn btn-ghost">
                  {t.money.keep}
                </button>
                <button type="button" onClick={cancelIt} disabled={busy || people.readOnly || !people.online} className="btn btn-ghost text-accent">
                  <Trash2 size={16} aria-hidden /> {t.money.bookings.confirmCancelBooking}
                </button>
              </span>
            ) : (
              <button ref={cancelFocus.triggerRef} type="button" onClick={() => setConfirmCancel(true)} disabled={busy || people.readOnly || !people.online} className="btn btn-ghost mr-auto text-accent">
                <Trash2 size={16} aria-hidden /> {t.money.bookings.cancelBooking}
              </button>
            ))}
          <DialogCancel />
          <button type="submit" form={formId} disabled={busy || people.readOnly || !people.online} className="btn btn-primary">
            {busy ? t.common.saving : t.money.bookings.saveBooking}
          </button>
        </>
      }
    >
      <p className="mb-4 text-sm text-ink-2">
        <span className="font-semibold text-ink">{itemName}</span>
        {editing ? t.money.bookings.editingNote(editing.user) : t.money.bookings.addedTo}
      </p>
      <form id={formId} onSubmit={submit} noValidate className="grid gap-4">
        {attempt > 0 && <ErrorSummary key={attempt} items={errorItems(errors)} />}
        {!editing && (
          <section aria-label={t.money.bookings.forwardTitle} className="grid gap-2.5">
            {(forward.address || !forward.byHand) && <div className="rounded-2xl border border-line px-3.5 py-3">
              <p className="flex items-center gap-2 text-sm font-semibold text-ink">
                <Mail size={16} className="shrink-0 text-accent" aria-hidden /> {t.money.bookings.forwardTitle}
              </p>
              <p className="mt-1 text-meta leading-snug text-ink-2">{forward.byHand && forward.address ? t.byHand.forward.dialog(forward.address) : forward.address ? t.money.bookings.forwardBody(forward.address) : t.money.bookings.forwardBodyNoAddress}</p>
              {forward.address && (
                <button type="button" onClick={() => copyAddress(forward.address!)} className="btn btn-secondary btn-sm mt-2">
                  <Copy size={14} aria-hidden /> {t.money.bookings.copyAddress}
                </button>
              )}
            </div>}
            {filesEnabled && (
              <div className="rounded-2xl border border-line px-3.5 py-3">
                <p className="flex items-center gap-2 text-sm font-semibold text-ink">
                  <Paperclip size={16} className="shrink-0 text-accent" aria-hidden /> {t.money.bookings.fileTitle}
                </p>
                <p className="mt-1 text-meta leading-snug text-ink-2">{t.money.bookings.fileBody}</p>
                <input
                  ref={fileInput}
                  type="file"
                  multiple
                  accept={[...ATTACHMENT_TYPES, ".pkpass"].join(",")}
                  className="sr-only"
                  tabIndex={-1}
                  aria-hidden
                  onChange={(e) => {
                    const picked = Array.from(e.target.files ?? []);
                    e.target.value = "";
                    const ok = picked.filter((f) => (ATTACHMENT_TYPES as readonly string[]).includes(f.type) || f.name.toLowerCase().endsWith(".pkpass"));
                    const big = ok.find((f) => f.size > ATTACHMENT_MAX_BYTES);
                    setFileError(ok.length < picked.length ? t.money.bookings.fileTypeError : big ? t.collab.tickets.tooBig(big.name) : "");
                    setFiles((xs) => [...xs, ...ok.filter((f) => f.size <= ATTACHMENT_MAX_BYTES)]);
                  }}
                />
                {files.length > 0 && (
                  <ul className="mt-2 grid gap-1">
                    {files.map((f, i) => (
                      <li key={`${f.name}-${i}`} className="flex items-center gap-1 rounded-lg bg-sunken pl-3 text-sm text-ink">
                        <span className="min-w-0 flex-1 truncate" title={f.name}>
                          {f.name}
                        </span>
                        <button type="button" aria-label={t.money.bookings.removeFile(f.name)} title={t.money.bookings.removeFile(f.name)} {...iconOnly("remove")} onClick={() => setFiles((xs) => xs.filter((_, j) => j !== i))} className="press hit grid size-11 shrink-0 place-items-center text-ink-3 hover:text-accent">
                          <X size={16} aria-hidden />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {fileError && (
                  <p role="alert" className="mt-1.5 text-xs problem">
                    {fileError}
                  </p>
                )}
                <button type="button" onClick={() => fileInput.current?.click()} className="btn btn-secondary btn-sm mt-2">
                  <Paperclip size={14} aria-hidden /> {t.money.bookings.chooseFile}
                </button>
              </div>
            )}
            <h3 className="subhead pt-1">{t.money.bookings.orEnter}</h3>
          </section>
        )}
        {party.length > 1 && (
          <div>
            <span className="label" id={`${uid}-for`}>
              {t.money.bookings.forWhom}
            </span>
            <div ref={forWhomRef} role="group" aria-labelledby={`${uid}-for`} aria-describedby={errors.forWhom ? forWhomErrId : undefined} className="flex flex-wrap gap-1.5">
              {party.map((token) => {
                const active = forWhom.includes(token);
                return (
                  <button
                    key={token}
                    type="button"
                    aria-pressed={active}
                    disabled={refundHistory || legacyIdentityLocked}
                    onClick={() => {
                      setForWhom((xs) => (active ? xs.filter((x) => x !== token) : [...xs, token]));
                      if (errors.forWhom) setErrors((x) => ({ ...x, forWhom: undefined }));
                    }}
                    className={clsx("chip press", active ? "border-ink bg-ink text-paper" : "bg-paper text-ink-2 hover:border-ink-3")}
                  >
                    {nameOfToken(token) ?? t.common.someone}
                  </button>
                );
              })}
            </div>
            {errors.forWhom ? (
              <p id={forWhomErrId} role="alert" className="mt-1.5 text-xs problem">
                {errors.forWhom}
              </p>
            ) : (
              <p className="mt-1.5 text-xs text-ink-3">{t.money.bookings.forWhomHint}</p>
            )}
          </div>
        )}
        <div>
          <label className="label" htmlFor={`${uid}-ref`}>
            {t.money.bookings.confirmationNumber}
          </label>
          <input
            id={`${uid}-ref`}
            ref={refRef}
            disabled={refundHistory || legacyIdentityLocked}
            className="field font-mono"
            placeholder={t.money.bookings.confirmationPlaceholder}
            value={ref}
            onChange={(e) => {
              setRef(e.target.value);
              if (errors.who) setErrors((x) => ({ ...x, who: undefined }));
            }}
            aria-invalid={!!errors.who}
            aria-describedby={errors.who ? whoErrId : undefined}
            aria-required={!provider}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
          />
          {errors.who && (
            <p id={whoErrId} className="mt-1.5 text-xs problem">
              {errors.who}
            </p>
          )}
        </div>
        <div className="grid grid-cols-[1fr_7rem] gap-2">
          <div className="col-span-2">
            <span className="label" id={`${uid}-when`}>
              {t.money.bookings.whenPaid}
            </span>
            <Segmented
              label={t.money.bookings.whenPaid}
              value={payMode}
              onChange={(k) => {
                setPayMode(k);
                if (errors.cost) setErrors((x) => ({ ...x, cost: undefined }));
              }}
              options={[
                { id: "paid", label: t.money.bookings.paidNow },
                { id: "later", label: t.money.bookings.payLater },
              ]}
            />
          </div>
          <div>
            <label className="label" htmlFor={`${uid}-cost`}>
              {later ? t.money.bookings.expectedAmount : t.money.bookings.amountPaid} {!later && <span className="font-normal">{t.money.optional}</span>}
            </label>
            <input
              id={`${uid}-cost`}
              ref={costRef}
              inputMode="decimal"
              className="field tabular-nums"
              placeholder="0"
              value={cost}
              disabled={!!selectedPayment || refundHistory || sharedMoneyLocked}
              onChange={(e) => {
                setCost(e.target.value);
                if (errors.cost) setErrors((x) => ({ ...x, cost: undefined }));
              }}
              aria-invalid={!!errors.cost}
              aria-describedby={errors.cost ? costErrId : undefined}
            />
          </div>
          <div>
            <label className="label" htmlFor={`${uid}-cur`}>
              {t.money.currency}
            </label>
            <select id={`${uid}-cur`} className="field" value={currency} disabled={!!selectedPayment || refundHistory || sharedMoneyLocked} onChange={(e) => setCurrency(e.target.value)}>
              {enterableCurrencies().map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </div>
          {errors.cost ? (
            <p id={costErrId} className="col-span-2 -mt-1 text-xs problem">
              {errors.cost}
            </p>
          ) : (
            <p className="col-span-2 -mt-1 text-xs text-ink-3">
              {later ? t.money.bookings.expectedHint : `${rateNote ? `${rateNote}. ` : ""}${t.money.bookings.paidRateHint}`}
            </p>
          )}
        </div>
        {later && (
          <div>
            <label className="label" htmlFor={`${uid}-due`}>
              {t.money.bookings.dueOn}
            </label>
            <input id={`${uid}-due`} type="date" className="field" value={dueOn} max={itemDay ? addDays(itemDay, 1) : undefined} onChange={(e) => setDueOn(e.target.value)} aria-describedby={`${uid}-due-hint`} />
            <p id={`${uid}-due-hint`} className="mt-1.5 text-xs text-ink-3">
              {t.money.bookings.dueHint}
            </p>
          </div>
        )}
        {/* Who paid sits with the amount, so the short path (no cost) stays three fields. */}
        {cost.trim() && payers.length > 1 && (
          <div>
            <span className="label" id={`${uid}-paid-by`}>
              {later ? t.money.bookings.expectedPayer : t.money.bookings.paidBy}
            </span>
            <div role="group" aria-labelledby={`${uid}-paid-by`} aria-describedby={`${uid}-paid-by-hint`} className="flex flex-wrap gap-1.5">
              {payers.map((token) => {
                const active = paidBy === token;
                return (
                  <button
                    key={token}
                    type="button"
                    aria-pressed={active}
                    disabled={!!selectedPayment}
                    onClick={() => setPaidBy(token)}
                    className={clsx("chip press", active ? "border-ink bg-ink text-paper" : "bg-paper text-ink-2 hover:border-ink-3")}
                  >
                    {payerName(token)}
                  </button>
                );
              })}
            </div>
            <p id={`${uid}-paid-by-hint`} className="mt-1.5 text-xs text-ink-3">
              {later ? "" : t.money.bookings.paidByHint}
              {editing && currentPayment && currentPayment.reports.length > 1 && paymentChoice === "keep" ? ` ${t.money.bookings.paidByAllReports}` : ""}
            </p>
          </div>
        )}
        <Disclosure key={moreKey} defaultOpen={!!editing || moreKey > 0} keepMounted title={<span>{t.money.bookings.moreDetails} <span className="font-normal text-ink-3">· {t.money.bookings.moreDetailsHint}</span></span>}>
          <div className="grid gap-4">
        {!later && (editing || existingPayments.length > 0) && (
          <div>
            <label className="label" htmlFor={`${uid}-payment`}>{t.money.bookings.paymentIdentity}</label>
            <select id={`${uid}-payment`} className="field" value={paymentChoice} disabled={refundHistory || people.readOnly || !people.online} onChange={(e) => choosePayment(e.target.value)} aria-invalid={!!errors.payment} aria-describedby={`${uid}-payment-hint`}>
              <option value="" disabled>{t.money.bookings.pickPayment}</option>
              {editing && <option value="keep">{t.money.bookings.keepPayment}</option>}
              <option value="new">{t.money.bookings.newPayment}</option>
              {existingPayments.filter((p) => p.id !== currentPayment?.id).map((p) => <option key={p.id} value={p.id}>{t.money.bookings.existingPayment}: {payerName(p.payer)} · {p.currency} {p.amount} · {p.date} · {p.reports[0].confirmation_ref ?? p.reports[0].provider}</option>)}
            </select>
            <p id={`${uid}-payment-hint`} className="mt-1 text-xs text-ink-3">{refundHistory ? t.money.bookings.refundIdentityLocked : t.money.bookings.paymentIdentityHint}</p>
            {sharedMoneyLocked && <p className="mt-1 text-xs text-ink-3">{currentPayment?.reports.every((r) => r.payment_id?.trim()) ? t.money.bookings.correctOriginalPayment : t.money.bookings.reconcileLegacyPayment}</p>}
            {selectedPayment && <p className="mt-1 text-xs text-ink-3">{t.money.bookings.existingPaymentHint(payerName(selectedPayment.payer))}</p>}
            {errors.payment && <p role="alert" className="mt-1 text-xs problem">{errors.payment}</p>}
          </div>
        )}
        <div>
          <span className="label" id={`${uid}-who`}>
            {t.money.bookings.bookedWith} <span className="font-normal">{t.money.bookings.orConfirmation}</span>
          </span>
          <div role="group" aria-labelledby={`${uid}-who`} aria-describedby={errors.who ? whoErrId : undefined} className="flex flex-wrap gap-1.5">
            {PROVIDERS.map((p) => {
              const active = chip === p;
              return (
                <button
                  key={p}
                  type="button"
                  aria-pressed={active}
                    disabled={refundHistory || legacyIdentityLocked}
                  onClick={() => {
                    setChip(active ? null : p);
                    if (errors.who) setErrors((x) => ({ ...x, who: undefined }));
                    if (p === "Other" && !active) setTimeout(() => otherRef.current?.focus(), 0);
                  }}
                  className={clsx("chip press", active ? "border-ink bg-ink text-paper" : "bg-paper text-ink-2 hover:border-ink-3")}
                >
                  {t.money.sources[p] ?? p}
                </button>
              );
            })}
          </div>
          {chip === "Other" && (
            <>
            <label className="sr-only" htmlFor={`${uid}-other`}>
              {t.money.bookings.bookedWithOther}
            </label>
            <input
              id={`${uid}-other`}
              ref={otherRef}
              disabled={refundHistory || legacyIdentityLocked}
              className="field mt-2"
              placeholder={t.money.bookings.otherPlaceholder}
              value={other}
              onChange={(e) => {
                setOther(e.target.value);
                if (errors.who) setErrors((x) => ({ ...x, who: undefined }));
              }}
              aria-invalid={!!errors.who && !ref.trim()}
              aria-describedby={errors.who ? whoErrId : undefined}
              aria-required={!ref.trim()}
              autoComplete="off"
            />
            </>
          )}
        </div>
        {!later && <div className="grid gap-2">
          <label className="flex items-center gap-2 text-sm text-ink-2" htmlFor={`${uid}-deposit`}>
            <input id={`${uid}-deposit`} type="checkbox" className="size-5 shrink-0" disabled={!!selectedPayment || refundHistory || sharedMoneyLocked} checked={isDeposit} onChange={(e) => { setIsDeposit(e.target.checked); if (!e.target.checked) setTotalCost(""); }} />
            {t.money.bookings.deposit}
          </label>
          {isDeposit && (
            <div>
              <label className="label" htmlFor={`${uid}-total-cost`}>{t.money.bookings.totalCost} <span className="font-normal">{t.money.optional}</span></label>
              <input id={`${uid}-total-cost`} ref={totalCostRef} inputMode="decimal" className="field tabular-nums" placeholder={t.money.bookings.totalUnknown} value={totalCost} disabled={!!selectedPayment || refundHistory || sharedMoneyLocked} onChange={(e) => { setTotalCost(e.target.value); if (errors.totalCost) setErrors((x) => ({ ...x, totalCost: undefined })); }} aria-invalid={!!errors.totalCost} aria-describedby={errors.totalCost ? totalCostErrId : undefined} />
              {errors.totalCost ? <p id={totalCostErrId} role="alert" className="mt-1 text-xs problem">{errors.totalCost}</p> : <p className="mt-1 text-xs text-ink-3">{t.money.bookings.totalHint}</p>}
            </div>
          )}
        </div>}
        {cost.trim() && !later && (
          <div className="grid grid-cols-[1fr_7rem] gap-2">
            <div className="col-span-2">
              <label className="label" htmlFor={`${uid}-paid-on`}>
                {t.money.bookings.paidOn}
              </label>
              <input id={`${uid}-paid-on`} type="date" className="field" value={paidOn} disabled={!!selectedPayment || refundHistory || sharedMoneyLocked} onChange={(e) => e.target.value && setPaidOn(e.target.value)} />
            </div>
            <div>
              <label className="label" htmlFor={`${uid}-charged`}>
                {t.money.yourCardCharged} <span className="font-normal">{t.money.optional}</span>
              </label>
              <input
                id={`${uid}-charged`}
                ref={chargedRef}
                inputMode="decimal"
                className="field tabular-nums"
                placeholder={t.money.bookings.fromStatement}
                value={charged}
                disabled={!!selectedPayment || refundHistory || sharedMoneyLocked}
                onChange={(e) => {
                  setCharged(e.target.value);
                  if (errors.charged) setErrors((x) => ({ ...x, charged: undefined }));
                }}
                aria-invalid={!!errors.charged}
                aria-describedby={errors.charged ? chargedErrId : undefined}
              />
            </div>
            <div>
              <label className="label" htmlFor={`${uid}-charged-cur`}>
                {t.money.chargedIn}
              </label>
              <select id={`${uid}-charged-cur`} className="field" value={chargedCur} disabled={!!selectedPayment || refundHistory || sharedMoneyLocked} onChange={(e) => setChargedCur(e.target.value as FxCurrency)}>
                {enterableCurrencies().filter((c) => c !== tripSettings().money.localCurrency).map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </div>
            {errors.charged ? (
              <p id={chargedErrId} role="alert" className="col-span-2 -mt-1 text-xs problem">
                {errors.charged}
              </p>
            ) : (
              <p className="col-span-2 -mt-1 text-xs text-ink-3">{t.money.bookings.rateLocked}</p>
            )}
          </div>
        )}
        <div>
          <label className="label" htmlFor={`${uid}-cancel-by`}>
            {t.money.bookings.freeCancelUntil} <span className="font-normal">{t.money.optional}</span>
          </label>
          <input id={`${uid}-cancel-by`} type="date" className="field" value={cancelBy} onChange={(e) => setCancelBy(e.target.value)} />
          {cancelBy && (
            <div className="mt-2 grid grid-cols-[7rem_1fr] gap-2">
              <div>
                <label className="label" htmlFor={`${uid}-cancel-time`}>
                  {t.money.bookings.cutoffTime} <span className="font-normal">{t.money.optional}</span>
                </label>
                <input id={`${uid}-cancel-time`} type="time" className="field tabular-nums" value={cancelTime} onChange={(e) => setCancelTime(e.target.value)} />
              </div>
              <div>
                <label className="label" htmlFor={`${uid}-cancel-tz`}>
                  {t.money.bookings.cutoffZone}
                </label>
                <select id={`${uid}-cancel-tz`} className="field" value={cancelTz} onChange={(e) => setCancelTz(e.target.value)} disabled={!cancelTime}>
                  {[...new Set([...cutoffZones(), cancelTz])].map((z) => (
                    <option key={z} value={z}>
                      {zoneName(z)}
                    </option>
                  ))}
                </select>
              </div>
              <p className="col-span-2 -mt-1 text-xs text-ink-3">{t.money.bookings.cutoffTimeHint}</p>
            </div>
          )}
          <p className="mt-1 text-xs text-ink-3">{t.money.bookings.cancelHint}</p>
        </div>
        <div>
          <label className="label" htmlFor={`${uid}-notes`}>
            {t.money.bookings.notes} <span className="font-normal">{t.money.optional}</span>
          </label>
          <textarea
            id={`${uid}-notes`}
            rows={2}
            className="field py-2"
            placeholder={t.money.bookings.notesPlaceholder}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
        </div>
          </div>
        </Disclosure>
        {conflict && (
          <p role="alert" className="problem-box px-3 py-2 text-sm problem">
            {editing ? t.money.bookings.changedMeanwhile : t.money.bookings.alreadySaved}
          </p>
        )}
        <p className="text-xs text-ink-3">{t.money.bookings.noCards}</p>
        {(people.readOnly || !people.online) && <p className="text-xs text-ink-3">{people.readOnly ? t.money.offlineSave : noAssistant(people.state?.triage) ? t.byHand.forward.offline : t.money.bookings.offlineNeeds}</p>}
      </form>
    </Dialog>
  );
}
