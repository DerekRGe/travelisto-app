import { Pencil } from "lucide-react";
import { Link } from "react-router";
import { t } from "@/i18n";
import { usePeople } from "@/lib/people";

/**
 * "Edit" on a view of the plan (an item's sheet, a day, a page): opens that row's form in the edit screens. Only the trip's owners
 * and travelers get it; a follower, someone viewing as family, and a preview never see the link (the API refuses them anyway).
 */
export function EditPlanLink({ to, name, label, className = "btn btn-secondary btn-sm" }: { to: string | null; name: string; label?: string; className?: string }) {
  const people = usePeople();
  if (!to || !people.isTraveler || people.readOnly) return null;
  return (
    <Link to={to} className={className}>
      <Pencil size={14} aria-hidden /> {label ?? t.planEdit.edit}
      <span className="sr-only"> {name}</span>
    </Link>
  );
}
