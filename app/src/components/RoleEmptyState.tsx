import type { ReactNode } from "react";
import { EmptyState } from "@/components/EmptyState";
import { type EmptyByRole, type EmptyRole, useEmptyRole } from "@/lib/empty-role";

/**
 * An empty page in the viewer's own words (lib/empty-role.ts). `step` is how this page does the one next step (a link or a
 * button), given the label and the role; a role whose words carry no step shows none, whatever the page passes.
 *   <RoleEmptyState words={t.x.empty} step={(label) => <Link to="/backlog" className="btn btn-secondary">{label}</Link>} />
 */
export function RoleEmptyState({
  words,
  step,
  heading,
  compact,
  className,
}: {
  words: EmptyByRole;
  step?: (label: string, role: EmptyRole) => ReactNode;
  heading?: "h1" | "h2";
  compact?: boolean;
  className?: string;
}) {
  const role = useEmptyRole();
  const w = words[role];
  return <EmptyState title={w.title} body={w.body} heading={heading} compact={compact} className={className} action={w.step && step ? step(w.step, role) : undefined} />;
}
