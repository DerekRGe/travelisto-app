/**
 * The List | Calendar switch of the Days page (issue 73). The choice is in the address (`?view=calendar`), so Back returns to it and a link
 * opens it; the list is the default and nothing is stored anywhere.
 */
import { CalendarDays, List } from "lucide-react";
import { useSearchParams } from "react-router";
import { Segmented } from "@/components/ui/Segmented";
import { t } from "@/i18n";

export type DaysView = "list" | "calendar";

export function useDaysView(): [DaysView, (v: DaysView) => void] {
  const [params, setParams] = useSearchParams();
  const view: DaysView = params.get("view") === "calendar" ? "calendar" : "list";
  const set = (v: DaysView) =>
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        if (v === "calendar") next.set("view", "calendar");
        else next.delete("view");
        return next;
      },
      { replace: true, preventScrollReset: true },
    );
  return [view, set];
}

export function DaysViewSwitch({ value, onChange, className }: { value: DaysView; onChange: (v: DaysView) => void; className?: string }) {
  const c = t.availability.calendar;
  return (
    <Segmented
      label={c.view}
      size="md"
      value={value}
      onChange={onChange}
      className={className}
      options={[
        { id: "list", label: c.list, icon: <List size={16} aria-hidden className="hidden sm:block" /> },
        { id: "calendar", label: c.calendar, icon: <CalendarDays size={16} aria-hidden className="hidden sm:block" /> },
      ]}
    />
  );
}
