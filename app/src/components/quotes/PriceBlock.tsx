import clsx from "clsx";
import { BadgeCheck, ExternalLink, Plus, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { PriceQuote, QuoteBasis } from "@/shared/api";
import { t } from "@/i18n";
import { iconOnly } from "@/components/ui/iconOnly";
import { useConfirmFocus } from "@/lib/confirm-focus";
import { Disclosure } from "../Disclosure";
import { useMoney } from "@/lib/currency";
import { usePeople } from "@/lib/people";
import {
  fmtAmount,
  fmtQuoteTotal,
  fmtQuoteUnit,
  fmtStamp,
  inCardUnit,
  normaliseQuote,
  useQuoteContext,
  vsEstimate,
  type Estimate,
  type QuoteContext,
} from "@/lib/quotes";
import { AddQuoteDialog } from "./AddQuoteDialog";
import { tripSettings } from "@/shared/trip-settings";

/** Small "quoted" marker: this price is real, not an estimate. */
export function QuotedMark({ className }: { className?: string }) {
  return (
    <span
      className={clsx(
        "inline-flex items-center gap-0.5 rounded-full bg-positive-soft px-1.5 text-xs leading-5 font-semibold text-positive",
        className,
      )}
    >
      <BadgeCheck size={12} aria-hidden />
      {t.money.quotes.quoted}
    </span>
  );
}

/**
 * Collapsed-row price: the latest real quote with a "quoted" marker, else the
 * estimate prefixed "~" and muted. Plain text only (it sits inside the row button).
 * The quote shows in the estimate's unit (`basis`, default the estimate's), so a
 * hotel's stay total reads per night like the rows around it.
 */
export function QuoteMetric({
  targetId,
  estimate,
  basis = estimate?.basis,
}: {
  targetId: string;
  estimate?: Estimate;
  basis?: QuoteBasis;
}) {
  const people = usePeople();
  const money = useMoney();
  const qc = useQuoteContext();
  const q = people.latestQuote(targetId);
  if (q) {
    const unit = inCardUnit(q, basis, qc);
    const shown = money.quoteUnit(unit);
    return (
      <span
        className="inline-flex items-center gap-1.5 font-semibold text-ink"
        title={t.money.quotes.quotedBy(fmtQuoteUnit(q), q.user, fmtStamp(q.created_at))}
      >
        {shown ?? fmtQuoteUnit(unit)}
        <QuotedMark />
      </span>
    );
  }
  if (!estimate) return null;
  return (
    <span className="text-ink-3" title={t.money.quotes.estimateNoPrice(money.cur !== tripSettings().money.localCurrency ? estimate.text : undefined)}>
      {money.estimate(estimate)}
    </span>
  );
}

/**
 * Expanded-card price: the latest quote big, its trip total, who and when,
 * how it compares with the estimate, older quotes in "Price history", and the
 * "Add price" button (plus any sibling action, e.g. "Check price on Trip.com").
 */
export function PriceBlock({
  targetId,
  itemName,
  estimate,
  defaultBasis = "per_person",
  defaultUrl,
  sources,
  context,
  bases,
  action,
}: {
  targetId: string;
  itemName: string;
  estimate?: Estimate;
  defaultBasis?: QuoteBasis;
  defaultUrl?: string;
  sources?: string[];
  context?: string;
  /** Basis chips offered in "Add price" (default all three). */
  bases?: readonly QuoteBasis[];
  /** Rendered before "Add price" (e.g. the pre-filled "Check price" link). */
  action?: ReactNode;
}) {
  const people = usePeople();
  const money = useMoney();
  const qc = useQuoteContext();
  const [open, setOpen] = useState(false);
  const quotes = people.quotesFor(targetId);
  const [latest, ...older] = quotes;

  return (
    <section
      aria-label={`${t.money.quotes.priceRegion}: ${itemName}`}
      className="rounded-xl border border-line bg-sunken/40 p-3"
    >
      {latest ? (
        <QuoteDetail q={latest} qc={qc} estimate={estimate} big />
      ) : (
        <p className="text-sm text-ink-2">
          {estimate ? (
            <>
              {t.money.quotes.estimate}{" "}
              <span className="font-medium text-ink">{money.estimate(estimate)}</span>
              {money.cur !== tripSettings().money.localCurrency && <span className="text-ink-3"> ({estimate.text})</span>}
              <span className="text-ink-3">{t.money.quotes.noPriceYetSuffix}</span>
            </>
          ) : (
            <span className="text-ink-3">{t.money.quotes.noPriceYet}</span>
          )}
        </p>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2 empty:hidden">
        {action}
        {/* Only to someone who can add one: a follower or a preview never sees it. */}
        {!people.readOnly && (
          <button type="button" disabled={!people.online} onClick={() => setOpen(true)} className="hit btn btn-secondary btn-sm">
            <Plus size={14} aria-hidden />
            {t.money.quotes.addPrice}
          </button>
        )}
      </div>
      {older.length > 0 && (
        <Disclosure title={t.money.quotes.priceHistory} count={older.length} className="mt-2">
          <ul className="space-y-3 pb-1">
            {older.map((q) => (
              <li key={q.id}>
                <QuoteDetail q={q} qc={qc} estimate={estimate} />
              </li>
            ))}
          </ul>
        </Disclosure>
      )}
      {open && (
        <AddQuoteDialog
          open
          onClose={() => setOpen(false)}
          targetId={targetId}
          itemName={itemName}
          defaultBasis={defaultBasis}
          defaultUrl={defaultUrl}
          sources={sources}
          context={context}
          bases={bases}
        />
      )}
    </section>
  );
}

/**
 * Compact price row for tight cards (e.g. alternative transport legs): who
 * added the latest quote and when, plus "Add price". Pair it with QuoteMetric,
 * which shows the amount itself.
 */
export function PriceLine({
  targetId,
  itemName,
  estimate,
  defaultBasis = "per_person",
  defaultUrl,
  sources,
  context,
  bases,
  className,
}: {
  targetId: string;
  itemName: string;
  estimate?: Estimate;
  defaultBasis?: QuoteBasis;
  defaultUrl?: string;
  sources?: string[];
  context?: string;
  bases?: readonly QuoteBasis[];
  className?: string;
}) {
  const people = usePeople();
  const money = useMoney();
  const qc = useQuoteContext();
  const [open, setOpen] = useState(false);
  const quotes = people.quotesFor(targetId);
  const latest = quotes[0];
  const vs = latest ? vsEstimate(latest, estimate, qc, money.local) : undefined;
  return (
    <div
      className={clsx(
        "flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-3",
        className,
      )}
    >
      {/* A quiet link, and only to someone who can add a price (W-F21). */}
      {!people.readOnly && (
        <button
          type="button"
          disabled={!people.online}
          onClick={() => setOpen(true)}
          className="hit -ml-1 inline-flex min-h-8 items-center gap-1 rounded px-1 text-meta font-medium text-ink-2 underline decoration-line-strong underline-offset-2 hover:text-ink disabled:opacity-50"
        >
          <Plus size={14} aria-hidden />
          {t.money.quotes.addPrice}
        </button>
      )}
      {latest && (
        <span>
          <span className="font-semibold text-ink-2">{latest.user}</span> ·{" "}
          <time dateTime={latest.created_at}>
            {fmtStamp(latest.created_at)}
          </time>
          {quotes.length > 1 && t.money.quotes.nPrices(quotes.length)}
          {vs && (
            <span
              className={clsx(
                "font-medium",
                vs.tone === "above"
                  ? "text-highlight"
                  : vs.tone === "below"
                    ? "text-positive"
                    : "text-ink-3",
              )}
            >
              {" "}
              · {vs.text}
            </span>
          )}
        </span>
      )}
      {open && (
        <AddQuoteDialog
          open
          onClose={() => setOpen(false)}
          targetId={targetId}
          itemName={itemName}
          defaultBasis={defaultBasis}
          defaultUrl={defaultUrl}
          sources={sources}
          context={context}
          bases={bases}
        />
      )}
    </div>
  );
}

function QuoteDetail({
  q,
  qc,
  estimate,
  big = false,
}: {
  q: PriceQuote;
  qc: QuoteContext;
  estimate?: Estimate;
  big?: boolean;
}) {
  const people = usePeople();
  const money = useMoney();
  const [confirm, setConfirm] = useState(false);
  const { triggerRef, keepRef, land } = useConfirmFocus(confirm);
  const n = normaliseQuote(q, qc);
  const total = fmtQuoteTotal(q, n);
  // The trip total in the viewer's display currency, when the quote is in another one.
  const inCur =
    q.currency !== money.cur && n.totalLocal !== undefined
      ? money.local(n.totalLocal)
      : undefined;
  const vs = vsEstimate(q, estimate, qc, money.local);
  // A stay or group total also per night / per person, to compare with the estimate.
  const unit = q.basis === "total" ? inCardUnit(q, estimate?.basis, qc) : undefined;
  const perUnit = unit && unit.basis !== "total" ? (money.quoteUnit(unit) ?? fmtQuoteUnit(unit)) : undefined;
  const pending = q.id.startsWith("tmp-");
  const mine = people.isMe(q.user_id, q.user) && !pending && !people.readOnly && people.online;
  return (
    <div className={clsx(pending && "is-dimmed")}>
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span
          className={clsx(
            "font-semibold tabular-nums text-ink",
            big ? "text-xl" : "text-sm",
          )}
        >
          {fmtAmount(q.amount, q.currency)}
          <span
            className={clsx(
              "font-normal text-ink-2",
              big ? "text-sm" : "text-xs",
            )}
          >
            {t.money.basisLong[q.basis]}
          </span>
        </span>
        {big && <QuotedMark />}
        {total && (
          <span className="text-sm tabular-nums text-ink-2">
            · {total}
            {inCur && <span className="text-ink-3"> ≈ {inCur}</span>}
          </span>
        )}
        {!total && inCur && (
          <span className="text-sm tabular-nums text-ink-3">≈ {inCur}</span>
        )}
        {perUnit && (
          <span className="text-sm tabular-nums text-ink-2">· {perUnit}</span>
        )}
      </div>
      <div className="mt-1 flex min-h-8 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-3">
        <span>
          <span className="font-semibold text-ink-2">{q.user}</span> ·{" "}
          <time dateTime={q.created_at}>{fmtStamp(q.created_at)}</time>
        </span>
        {(q.source || q.url) &&
          (q.url ? (
            <a
              href={q.url}
              target="_blank"
              rel="noreferrer"
              className="hit inline-flex items-center gap-1 font-medium text-ink-2 underline decoration-line-strong underline-offset-2 hover:text-ink"
            >
              {q.source ? (t.money.sources[q.source] ?? q.source) : t.money.quotes.link}
              <ExternalLink size={12} aria-hidden />
            </a>
          ) : (
            <span>{t.money.quotes.via(t.money.sources[q.source ?? ""] ?? q.source ?? "")}</span>
          ))}
        {vs && (
          <span
            className={clsx(
              "font-medium",
              vs.tone === "above"
                ? "text-highlight"
                : vs.tone === "below"
                  ? "text-positive"
                  : "text-ink-3",
            )}
          >
            {vs.text}
          </span>
        )}
        {mine &&
          (confirm ? (
            <span className="ml-auto flex items-center gap-1">
              <button
                ref={keepRef}
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setConfirm(false)}
              >
                {t.money.keep}
              </button>
              <button
                type="button"
                className="btn btn-sm bg-accent text-on-accent"
                onClick={() => {
                  land();
                  setConfirm(false);
                  people.deleteQuote(q.id).catch(() => {});
                }}
              >
                {t.money.quotes.deletePrice}
              </button>
            </span>
          ) : (
            <button
              ref={triggerRef}
              type="button"
              onClick={() => setConfirm(true)}
              className="hit ml-auto grid size-8 place-items-center rounded-full text-ink-3 transition-colors hover:bg-sunken hover:text-accent"
              aria-label={t.money.quotes.deleteThisPrice}
              title={t.money.quotes.deleteThisPrice}
              {...iconOnly("remove")}
            >
              <Trash2 size={14} aria-hidden />
            </button>
          ))}
      </div>
      {q.note && (
        <p className="mt-0.5 text-xs leading-relaxed whitespace-pre-wrap text-ink-2">
          {q.note}
        </p>
      )}
    </div>
  );
}
