/**
 * A page's own "+" in the phone header, where every other page has the app's Add (lib/header-slot.ts).
 *
 *   <HeaderAdd label={t.money.spend.addSpend} onClick={add} disabled={!people.myName} />
 */
import { Plus } from "lucide-react";
import { createPortal } from "react-dom";
import { iconOnly } from "@/components/ui/iconOnly";
import { useHeaderSlot } from "@/lib/header-slot";

export function HeaderAdd({ label, onClick, disabled }: { label: string; onClick: () => void; disabled?: boolean }) {
  const slot = useHeaderSlot();
  if (!slot) return null;
  return createPortal(
    <button type="button" onClick={onClick} disabled={disabled} aria-label={label} title={label} {...iconOnly("add")} className="capture-add btn btn-primary press size-[44px] min-h-0 shrink-0 rounded-full p-0">
      <Plus size={22} strokeWidth={2} aria-hidden />
    </button>,
    slot,
  );
}
