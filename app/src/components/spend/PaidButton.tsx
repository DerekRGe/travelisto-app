/**
 * "Paid" on a stop, or anywhere: opens the one-field spend sheet (QuickSpendDialog.tsx).
 *
 *   <PaidButton itemId="hillfield-tour" date="2027-02-12" variant="tile" />
 *   openSpendDialog({ itemId, date, amount, files })   // from any code; the host is mounted once in the shell
 *
 * `itemId`: the plan item the stop is for (fills name, kind, day, city, who's on it). Without it the form
 * asks for the amount and a kind. `files` (a receipt photo) are accepted but not stored yet: spends have no
 * file storage (TODO in QuickSpendDialog).
 */
import clsx from "clsx";
import { Receipt } from "lucide-react";
import { t } from "@/i18n";
import { usePeople } from "@/lib/people";
import { requestSpend } from "@/lib/spend-dialog";
import { ACTION_TILE, TILE_ICON } from "@/components/ui/tile";

export function openSpendDialog(opts: { itemId?: string; date?: string; amount?: number; files?: File[] } = {}): void {
  requestSpend(opts);
}

export function PaidButton({ itemId, date, label, variant = "button" }: { itemId?: string; date?: string; label?: string; variant?: "tile" | "button" }) {
  const people = usePeople();
  const text = label ?? t.money.spend.quick.paid;
  return (
    <button
      type="button"
      disabled={!people.myName}
      onClick={() => openSpendDialog({ itemId, date })}
      className={clsx(variant === "tile" ? ACTION_TILE : "btn btn-secondary min-h-11")}
    >
      <Receipt size={variant === "tile" ? TILE_ICON : 16} aria-hidden /> {text}
    </button>
  );
}
