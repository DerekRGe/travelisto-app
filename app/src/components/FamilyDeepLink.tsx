import type { ReactNode } from "react";
import { Navigate, useLocation } from "react-router";
import { useContent } from "@/lib/content";
import { familyRedirect, useRoleLinks } from "@/lib/links";
import { useOptionalPeople } from "@/lib/people";
import { Skeleton } from "./Skeleton";

/** A traveler page opened by family: straight to the same thing in their itinerary when it's there; otherwise the page shows its notice. */
export function FamilyDeepLink({ children }: { children: ReactNode }) {
  const { pathname, hash } = useLocation();
  const { data, status } = useContent();
  const links = useRoleLinks();
  if (!useOptionalPeople()?.isFamily) return children;
  if (!data && status !== "error") return <Skeleton className="h-96" />;
  const to = data && familyRedirect(links, pathname, hash);
  return to ? <Navigate to={to} replace /> : children;
}
