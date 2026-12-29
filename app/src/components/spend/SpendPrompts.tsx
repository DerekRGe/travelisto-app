/**
 * "Did you pay for …?" at the top of Spend (lib/spend-prompts.ts): items someone else recorded their part of
 * and I haven't. Up to three at a time, the rest behind "Show all". Each one: Add my spend (the add form
 * filled in for that item, just me), Someone else paid, or Not doing this (both hidden for me only, with
 * Undo, and "N hidden" brings them back). Renders nothing when there's nothing to ask.
 */
import { useState } from "react";
import { planningRates } from "@/components/budget/model";
import { CATEGORY_META, categoryFor, fmtMoney, fmtPaid, itemTitle, rowValue } from "@/lib/spend";
import { useShownCurrency } from "@/lib/currency";
import { tripToday } from "@/lib/dates";
import { usePeople } from "@/lib/people";
import { shareOf, type SpendPrompt, useSpendPrompts } from "@/lib/spend-prompts";
import { shareFraction } from "@/shared/shares";
import { toast } from "@/lib/toast";
import { t } from "@/i18n";
import type { SpendDismissReason } from "@/shared/api";
import { IconTile } from "@/components/IconTile";
import { Panel } from "@/components/finance/Dash";
import type { ExpensePrefill } from "./ExpenseDialog";

const VISIBLE = 3;

export function SpendPrompts({ onAdd }: { onAdd: (p: ExpensePrefill) => void }) {
  const people = usePeople();
  const { open, hidden } = useSpendPrompts();
  const cur = useShownCurrency();
  const rates = planningRates(people.state?.fx_latest);
  const [all, setAll] = useState(false);
  const [showHidden, setShowHidden] = useState(false);
  if (!open.length && !hidden.length) return null;
  const m = t.money.spend.prompts;
  // Only hidden ones: a quiet line to bring them back, not a whole panel.
  if (!open.length && !showHidden)
    return (
      <button type="button" onClick={() => setShowHidden(true)} aria-expanded={false} className="hit justify-self-start text-xs text-ink-3 underline">
        {m.hiddenAlone(hidden.length)}
      </button>
    );

  // What one person's part cost, in the page's currency at its own date's rate (as every figure on Spend).
  // No rate for the page's currency on that day (Q.3): the part as it was paid, in its own currency.
  const partText = (p: SpendPrompt["paidBy"][number]) => {
    const v = rowValue(p.row, cur, rates).value;
    return v === null ? fmtPaid(shareOf(p.row, p.name), p.row.currency) : fmtMoney(v * shareFraction(p.row, p.name), cur);
  };
  const paidLine = (p: SpendPrompt) =>
    p.paidBy
      .slice(0, 2)
      .map((x) => m.paidBy(x.name, partText(x)))
      .join(" · ");

  const prefillFor = (p: SpendPrompt): ExpensePrefill => {
    const first = p.paidBy[0];
    const it = p.item.item as { date?: string; check_in?: string };
    return {
      item_id: p.item.id,
      description: itemTitle(p.item),
      category: categoryFor(p.item),
      date: it.date ?? it.check_in ?? tripToday(),
      currency: first.row.currency,
      hint: m.hint(first.name, fmtPaid(shareOf(first.row, first.name), first.row.currency)),
    };
  };

  const dismiss = (p: SpendPrompt, reason: SpendDismissReason) => {
    people
      .setSpendDismissal(p.item.id, reason)
      .then(() =>
        toast.success(reason === "covered" ? m.hidCovered : m.hidSkip, {
          label: t.common.undo,
          onClick: () => void people.setSpendDismissal(p.item.id, null).catch(() => {}),
        }),
      )
      .catch(() => {
        /* toast shown by usePeople */
      });
  };

  const shown = all ? open : open.slice(0, VISIBLE);
  return (
    <Panel
      title={m.title}
      aside={
        <span className="flex flex-wrap items-center gap-3 text-xs">
          {open.length > VISIBLE && (
            <button type="button" onClick={() => setAll((a) => !a)} aria-expanded={all} className="hit font-medium text-ink-2 underline">
              {all ? m.showFewer : m.showAll(open.length)}
            </button>
          )}
          {hidden.length > 0 && (
            <button type="button" onClick={() => setShowHidden((h) => !h)} aria-expanded={showHidden} className="hit text-ink-3 underline">
              {m.hidden(hidden.length)}
            </button>
          )}
        </span>
      }
    >
      {shown.length > 0 && (
        <ul className="-mx-4 -my-1 divide-y divide-line sm:-mx-5">
          {shown.map((p) => (
            <li key={p.item.id} className="flex items-start gap-3 px-4 py-3 sm:px-5">
              {/* The tile only where there's room: on a phone the actions need the width. */}
              <span className="hidden sm:block">
                <IconTile icon={CATEGORY_META[categoryFor(p.item)].icon} tone={CATEGORY_META[categoryFor(p.item)].tone} />
              </span>
              <div className="min-w-0 flex-1">
                <p id={`sp-${p.item.id}`} className="line-clamp-2 text-copy text-ink [overflow-wrap:anywhere]">
                  <span className="sr-only">{m.question(itemTitle(p.item))}</span>
                  <span aria-hidden>{itemTitle(p.item)}</span>
                </p>
                <p className="text-xs tabular-nums text-ink-3">{paidLine(p)}</p>
                <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
                  <button type="button" onClick={() => onAdd(prefillFor(p))} disabled={!people.myName} aria-describedby={`sp-${p.item.id}`} className="btn btn-primary btn-sm">
                    {m.addMine}
                  </button>
                  <button type="button" onClick={() => dismiss(p, "covered")} aria-describedby={`sp-${p.item.id}`} className="hit py-1 text-xs font-medium text-ink-2 underline">
                    {m.covered}
                  </button>
                  <button type="button" onClick={() => dismiss(p, "skip")} aria-describedby={`sp-${p.item.id}`} className="hit py-1 text-xs font-medium text-ink-2 underline">
                    {m.skip}
                  </button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
      {showHidden && hidden.length > 0 && (
        <ul className={shown.length ? "-mx-4 mt-3 divide-y divide-line border-t border-line sm:-mx-5" : "-mx-4 -my-1 divide-y divide-line sm:-mx-5"}>
          {hidden.map((p) => (
            <li key={p.item.id} className="flex items-center gap-3 px-4 py-2.5 sm:px-5">
              <span className="min-w-0 flex-1">
                <span className="line-clamp-1 text-sm text-ink-2 [overflow-wrap:anywhere]">{itemTitle(p.item)}</span>
                <span className="block text-xs text-ink-3">{p.dismissed === "covered" ? m.covered : m.skip}</span>
              </span>
              <button type="button" onClick={() => void people.setSpendDismissal(p.item.id, null).catch(() => {})} className="btn btn-ghost btn-sm">
                {m.bringBack}
              </button>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
