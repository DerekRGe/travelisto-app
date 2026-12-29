import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { AdminUsage } from "./AdminUsage";
import { ADMIN_CARD_TITLE } from "./AdminTitles";
import { isAdmin, usePortal } from "./PortalApp";
import { adminText, text } from "./text";

/**
 * The admin section (roadmap 2.4, U.5): Overview (this page), Trips, a trip's own page, People, Looks and the place catalogue, each
 * its own page with Back (src/portal/back.ts). Shown only to an account with `platform.admin`; the Worker checks the grant on every
 * call under /api/admin/, so a page hiding itself from others is a courtesy, not the lock. A platform admin manages a trip's
 * settings, people and life here; its plan, bookings and journal stay with its members (the Worker refuses them to anyone else).
 */
export function AdminGate({ children }: { children: ReactNode }) {
  const { state } = usePortal();
  const t = text().admin;
  if (state.status === "loading")
    return (
      <p role="status" className="py-10 text-center text-ink-3">
        {text().portal.loading}
      </p>
    );
  if (state.status === "failed" || !isAdmin(state.data))
    return (
      <div className="mx-auto max-w-md space-y-4 py-10 text-center">
        <p role="alert" className="text-ink-2">
          {state.status === "failed" ? t.loadFailed : t.forbidden}
        </p>
        <Link to="/" className="btn btn-secondary">
          {t.back}
        </Link>
      </div>
    );
  return <>{children}</>;
}

/** A page's heading and the sentence under it, the same on every admin page. */
export function AdminHeading({ title, lede }: { title: string; lede?: string }) {
  return (
    <div>
      <h1 className="font-display text-display font-medium tracking-tight [overflow-wrap:anywhere] text-ink">{title}</h1>
      {lede && <p className="mt-2 max-w-2xl text-copy leading-relaxed text-ink-2">{lede}</p>}
    </div>
  );
}

/** The section's pages, as the overview lists them. */
const SECTIONS = ["trips", "people", "looks", "catalogue"] as const;

export function AdminPage({ children }: { children?: ReactNode }) {
  const a = adminText();
  return (
    <AdminGate>
      <div className="space-y-8">
        <AdminHeading title={a.overview.title} lede={a.overview.lede} />
        <nav aria-label={a.nav.label}>
          <ul className="grid gap-2 sm:grid-cols-2">
            {SECTIONS.map((s) => (
              <li key={s}>
                <Link to={`/admin/${s}`} className="card flex h-full min-h-11 items-center gap-3 p-4 text-ink transition-colors hover:bg-sunken">
                  <span className="min-w-0 flex-1">
                    <span className={`block ${ADMIN_CARD_TITLE}`}>{a.nav[s]}</span>
                    <span className="block text-meta text-ink-3">{a.navHelp[s]}</span>
                  </span>
                  <ChevronRight size={18} aria-hidden className="shrink-0 text-ink-3" />
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <AdminUsage />
        {children}
      </div>
    </AdminGate>
  );
}
