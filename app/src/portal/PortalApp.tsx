import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { createBrowserRouter, Link, Outlet, useLocation, type RouteObject } from "react-router";
import { logoSvg } from "@/shared/brand-art";
import type { PortalTrips } from "@/shared/portal";
import { AccountMenu } from "./AccountMenu";
import { AdminLooksPage } from "./AdminLooksPage";
import { AdminPage } from "./AdminPage";
import { AdminPeoplePage } from "./AdminPeoplePage";
import { AdminTripPage } from "./AdminTripPage";
import { AdminTripsPage } from "./AdminTripsPage";
import { CataloguePage } from "./CataloguePage";
import { HelpPage } from "./HelpPage";
import { HomePage } from "./HomePage";
import { LanguageSwitch } from "./LanguageSwitch";
import { NewTripPage } from "./NewTripPage";
import { PortalFeedback, usePortalFeedback, feedbackWords } from "./PortalFeedback";
import { portalApi } from "./api";
import { portalBackFor } from "./back";
import { helpFor } from "./help-guide";
import { portalLang, text } from "./text";

export type PortalState = { status: "loading" } | { status: "failed" } | { status: "ready"; data: PortalTrips };

const Ctx = createContext<{ state: PortalState; reload: () => void; refresh: () => void } | null>(null);
export function usePortal() {
  const c = useContext(Ctx);
  if (!c) throw new Error("usePortal outside the portal");
  return c;
}

export const canCreate = (d: PortalTrips) => d.grants.some((g) => g.grant === "trips.create");
export const isAdmin = (d: PortalTrips) => d.grants.some((g) => g.grant === "platform.admin");

/** Loads the signed-in account's trips and grants once; the pages read them from here. */
export function PortalData({ children, load = portalApi.trips }: { children: React.ReactNode; load?: () => Promise<PortalTrips> }) {
  const [state, setState] = useState<PortalState>({ status: "loading" });
  const reload = useCallback(() => {
    load().then(
      (data) => setState({ status: "ready", data }),
      () => setState({ status: "failed" }),
    );
  }, [load]);
  useEffect(() => reload(), [reload]);
  // `refresh` re-reads without the loading line (after something changed here); `reload` is the retry after a failure.
  const retry = () => {
    setState({ status: "loading" });
    reload();
  };
  return <Ctx.Provider value={{ state, reload: retry, refresh: reload }}>{children}</Ctx.Provider>;
}

/** Travelisto's mark: ink on paper in either mode (its colours are the page's own variables). */
const brand = logoSvg({ seal: "Tr", glyph: "var(--paper)", tile: "var(--ink)", size: 32 });

function Layout() {
  const { state } = usePortal();
  const t = text();
  return (
    <PortalFeedback enabled={state.status === "ready"}>
    <div className="relative isolate min-h-dvh">
      <div className="portal-doodles" aria-hidden />
      <div className="mx-auto flex min-h-dvh w-full max-w-5xl flex-col px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(3rem,env(safe-area-inset-bottom))] sm:px-8 sm:pt-6">
      <a href="#main" className="skip-link">
        {t.portal.skipToContent}
      </a>
      <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 pb-4">
        <Link to="/" className="flex min-h-11 items-center gap-2.5 rounded-lg font-display text-xl font-semibold tracking-[-0.01em] text-ink">
          <span aria-hidden dangerouslySetInnerHTML={{ __html: brand }} />
          {t.product}
        </Link>
        {/* Where the screen is too narrow for brand, language and account on one row, the brand keeps its row and these two wrap under it. */}
        <div className="ml-auto flex items-center gap-2">
          <LanguageSwitch />
          {state.status === "ready" && <AccountMenu email={state.data.email} admin={isAdmin(state.data)} />}
        </div>
      </header>
      <main id="main" className="flex-1" tabIndex={-1}>
        <PortalBack />
        <Outlet />
      </main>
      </div>
    </div>
    </PortalFeedback>
  );
}

/** Back to the page's parent (back.ts), above every page below the trips page; the trip app's Back link, in the portal's look. */
function PortalBack() {
  const { state } = usePortal();
  const back = portalBackFor(useLocation().pathname);
  if (!back) return null;
  // Signed out (the help page is readable without an account), the page above is the sign-in page.
  const label = state.status === "failed" ? text().signIn.title : back.label;
  return (
    <Link to={back.to} className="mb-1 -ml-1 inline-flex min-h-11 items-center gap-1.5 rounded-lg px-1 text-sm text-ink-3 transition-colors hover:text-ink">
      <ArrowLeft size={16} aria-hidden />
      {label}
    </Link>
  );
}

/** The help page with its Send feedback entry (roadmap U.7): the general option, no page attached. Signed out, a way to sign in first. */
function HelpWithFeedback() {
  const open = usePortalFeedback();
  const h = feedbackWords();
  const t = text();
  return (
    <HelpPage
      feedback={
        open ? (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <button type="button" className="btn btn-primary" onClick={() => open(false)}>
              {h.entry}
            </button>
            <span className="text-meta text-ink-3">{helpFor(portalLang()).feedback.shortcut.replace("{keys}", h.shortcutKeys)}</span>
          </div>
        ) : (
          <p className="text-ink-2">
            {helpFor(portalLang()).feedback.signedOut}{" "}
            <a href="/" className="hit font-medium text-ink underline underline-offset-4">
              {t.signIn.title}
            </a>
          </p>
        )
      }
    />
  );
}

export const portalRoutes: RouteObject[] = [
  {
    path: "/",
    element: <Layout />,
    children: [
      { index: true, element: <HomePage /> },
      { path: "admin", element: <AdminPage /> },
      { path: "admin/trips", element: <AdminTripsPage /> },
      { path: "admin/trips/:id", element: <AdminTripPage /> },
      { path: "admin/people", element: <AdminPeoplePage /> },
      { path: "admin/looks", element: <AdminLooksPage /> },
      { path: "admin/catalogue", element: <CataloguePage /> },
      { path: "new", element: <NewTripPage /> },
      { path: "help", element: <HelpWithFeedback /> },
      { path: "*", element: <HomePage /> },
    ],
  },
];

export const createPortalRouter = () => createBrowserRouter(portalRoutes);
