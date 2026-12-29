/**
 * Who shares a spend: Split evenly (pick the people) · Just me · Set amounts (one number each, the amount
 * left shown live). The state and what it saves are in lib/spend-split.ts.
 *   <SplitEditor travelers={…} me="Alex" amount={120} currency="local currency" value={state} onChange={setState} labelId={id} />
 */
import clsx from "clsx";
import { Segmented } from "@/components/ui/Segmented";
import { t } from "@/i18n";
import { amountLeft, amountsFromEven, type SplitMode, type SplitState } from "@/lib/spend-split";
import { fmtPaid } from "@/lib/spend";
import type { ExpenseCurrency } from "@/shared/api";

const chipCls = (active: boolean) => clsx("chip press", active ? "border-ink bg-ink text-paper" : "bg-paper text-ink-2 hover:border-ink-3");

export function SplitEditor({ travelers, label = (n: string) => n, me, amount, currency, value, onChange, labelId, errorId }: { travelers: readonly string[]; /** How a person (an id, in the spend dialogs) is shown. */ label?: (who: string) => string; me: string; amount: number; currency: ExpenseCurrency; value: SplitState; onChange: (s: SplitState) => void; labelId: string; errorId?: string }) {
  const m = t.money.spend.splitMode;
  const setMode = (mode: SplitMode) => {
    if (mode === value.mode) return;
    if (mode === "amounts") onChange({ ...value, mode, amounts: Object.keys(value.amounts).length ? value.amounts : amountsFromEven(amount, value.mode === "me" ? [me] : value.people) });
    else if (mode === "me") onChange({ ...value, mode, people: [me] });
    else onChange({ ...value, mode, people: value.people.length > 1 ? value.people : [...travelers] });
  };
  const toggle = (n: string) => onChange({ ...value, people: value.people.includes(n) ? value.people.filter((x) => x !== n) : travelers.filter((p) => p === n || value.people.includes(p)) });
  const left = Number.isFinite(amount) && amount > 0 ? amountLeft(amount, value.amounts, { currency }) : NaN;
  const settled = Number.isFinite(left) && Math.abs(left) <= 0.01;
  return (
    <div>
      <Segmented
        label={m.label}
        value={value.mode}
        onChange={setMode}
        options={[
          { id: "even", label: m.even },
          { id: "me", label: m.justMe },
          { id: "amounts", label: m.amounts },
        ]}
        fill
      />
      {value.mode === "even" && (
        <div role="group" aria-labelledby={labelId} aria-describedby={errorId} className="mt-2 flex flex-wrap gap-1.5">
          {travelers.map((p) => (
            <button key={p} type="button" aria-pressed={value.people.includes(p)} onClick={() => toggle(p)} className={chipCls(value.people.includes(p))}>
              {label(p)}
            </button>
          ))}
        </div>
      )}
      {value.mode === "me" && <p className="mt-2 text-xs text-ink-3">{m.meOnly}</p>}
      {value.mode === "amounts" && (
        <div className="mt-2 grid gap-2">
          {travelers.map((p) => (
            <div key={p} className="grid grid-cols-[1fr_7rem] items-center gap-2">
              <label className="text-sm text-ink-2" htmlFor={`${labelId}-amt-${p}`}>{m.partOf(label(p))}</label>
              <input
                id={`${labelId}-amt-${p}`}
                inputMode="decimal"
                className="field tabular-nums"
                placeholder="0"
                value={value.amounts[p] ?? ""}
                onChange={(e) => onChange({ ...value, amounts: { ...value.amounts, [p]: e.target.value } })}
                autoComplete="off"
              />
            </div>
          ))}
          <p role="status" aria-describedby={errorId} className={clsx("text-xs tabular-nums", settled ? "text-ink-3" : "problem")}>
            {Number.isNaN(left) ? m.mustAdd : settled ? m.addsUp : left > 0 ? m.left(fmtPaid(left, currency)) : m.over(fmtPaid(-left, currency))}
          </p>
        </div>
      )}
    </div>
  );
}
