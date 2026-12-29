/**
 * Route table (mirrors docs/webapp-plan.md). Feature pages are lazy-loaded.
 * Any other path falls through to DocRoute, which renders the markdown page
 * whose PageMeta.slug matches (e.g. /prepare/apps, /food/michelin-guide), or 404.
 */
import { createBrowserRouter, Navigate, type RouteObject } from "react-router";
import { FamilyDeepLink } from "@/components/FamilyDeepLink";
import { TravelersOnly } from "@/components/TravelersOnly";
import { usePeople } from "@/lib/people";
import { DocRoute } from "@/pages/DocPage";
import HomePage from "@/pages/HomePage";
import { ErrorPage } from "./ErrorPage";
import { MORE_HUB, PAST_HUB, SETTINGS_SECTIONS, TOGETHER_ANCHOR, TRIP_HUB } from "./nav";
import { PageViews } from "./PageViews";
import { Shell } from "./Shell";

const page = (load: () => Promise<{ default: React.ComponentType }>): Pick<RouteObject, "lazy"> => ({
  lazy: async () => ({ Component: (await load()).default }),
});

/** A page family members don't get (nav.ts `travelersOnly`). */
const travelersPage = (load: () => Promise<{ default: React.ComponentType }>): Pick<RouteObject, "lazy"> => ({
  lazy: async () => {
    const Page = (await load()).default;
    return {
      Component: () => (
        <TravelersOnly>
          <Page />
        </TravelersOnly>
      ),
    };
  },
});

/** A travelers' page that also has a family equivalent for links to one city or item. */
const deepLinkPage = (load: () => Promise<{ default: React.ComponentType }>): Pick<RouteObject, "lazy"> => ({
  lazy: async () => {
    const Page = (await load()).default;
    return {
      Component: () => (
        <FamilyDeepLink>
          <TravelersOnly>
            <Page />
          </TravelersOnly>
        </FamilyDeepLink>
      ),
    };
  },
});

/** Family members and travelers get different pages at the same address. */
const byRole = (family: () => Promise<{ default: React.ComponentType }>, traveler: () => Promise<{ default: React.ComponentType }>): Pick<RouteObject, "lazy"> => ({
  lazy: async () => {
    const [F, T] = await Promise.all([family(), traveler()]);
    return {
      Component: function ByRole() {
        const { isFamily } = usePeople();
        return isFamily ? <F.default /> : <T.default />;
      },
    };
  },
});

export const routes: RouteObject[] = [
  {
    path: "/",
    element: (
      <>
        <Shell />
        <PageViews />
      </>
    ),
    errorElement: <ErrorPage />,
    hydrateFallbackElement: <div />,
    children: [
      {
        errorElement: <ErrorPage inline />,
        children: [
          { index: true, element: <HomePage /> },
          // Trip: the hub for the Trip pages, with Together inside it
          { path: TRIP_HUB.slice(1), ...travelersPage(() => import("@/pages/HubPage")) },
          // After the trip: Prepare, Ideas, Approvals and Edit plan on one page (before that it opens Trip)
          { path: PAST_HUB.slice(1), ...travelersPage(() => import("@/pages/HubPage")) },
          { path: "itinerary", ...byRole(() => import("@/pages/FamilyDaysPage"), () => import("@/pages/ItineraryPage")) },
          // Unavailable hours, all on one page (decided 2026-12-09). A static segment, so it is matched before a day's address.
          { path: "itinerary/hours", ...travelersPage(() => import("@/pages/HoursPage")) },
          { path: "itinerary/:date",...byRole(() => import("@/pages/FamilyDayPage"), () => import("@/pages/DayPage")) },
          { path: "journal", ...page(() => import("@/pages/JournalPage")) },
          // After the trip: the trip as it happened. Travelers and family; Home before the trip is over.
          { path: "keepsake", ...page(() => import("@/pages/KeepsakePage")) },
          { path: "bookings", ...travelersPage(() => import("@/pages/BookingsPage")) },
          { path: "budget", ...travelersPage(() => import("@/pages/BudgetPage")) },
          { path: "spend", ...travelersPage(() => import("@/pages/SpendPage")) },
          { path: "decisions", ...travelersPage(() => import("@/pages/DecisionsPage")) },
          // Trip documents (roadmap phase F): the list, and one document in the reader. Never a follower's (the Worker refuses them too).
          { path: "documents", ...travelersPage(() => import("@/pages/DocumentsPage")) },
          { path: "documents/:id", ...travelersPage(() => import("@/pages/DocumentReaderPage")) },
          // Explore
          { path: "explore", ...travelersPage(() => import("@/pages/HubPage")) },
          { path: "map", ...page(() => import("@/pages/MapPage")) },
          { path: "destinations", ...travelersPage(() => import("@/pages/DestinationsPage")) },
          { path: "destinations/:city", ...deepLinkPage(() => import("@/pages/DestinationPage")) },
          { path: "hotels", ...deepLinkPage(() => import("@/pages/HotelsPage")) },
          { path: "food", ...deepLinkPage(() => import("@/pages/FoodPage")) },
          { path: "experiences", ...deepLinkPage(() => import("@/pages/ExperiencesPage")) },
          { path: "shopping", ...deepLinkPage(() => import("@/pages/ShoppingPage")) },
          { path: "transport", ...deepLinkPage(() => import("@/pages/TransportPage")) },
          { path: "culture", ...travelersPage(() => import("@/pages/GroupPage")) },
          { path: "sources", ...travelersPage(() => import("@/pages/GroupPage")) },
          // Prepare
          { path: "prepare", ...travelersPage(() => import("@/pages/PreparePage")) },
          { path: "prepare/tasks", ...travelersPage(() => import("@/pages/PrepTasksPage")) },
          { path: "prepare/tips", ...travelersPage(() => import("@/pages/PrepTipsPage")) },
          // The old checklist page is the All tasks list now
          { path: "prepare/checklist", element: <Navigate to="/prepare/tasks" replace /> },
          // Edit the plan: the owners' and travelers' forms for every kind of plan item (roadmap 3.3)
          { path: "plan/edit/*", ...travelersPage(() => import("@/pages/PlanEditPage")) },
          // The phone's last tab in every phase: a short index of the hubs (app/nav.ts moreGroups)
          { path: MORE_HUB.slice(1), ...travelersPage(() => import("@/pages/HubPage")) },
          // Together is a part of Trip: its old address lands on that part
          { path: "collaborate", element: <Navigate to={`${TRIP_HUB}#${TOGETHER_ANCHOR}`} replace /> },
          { path: "backlog", ...travelersPage(() => import("@/pages/BacklogPage")) },
          { path: "share", ...travelersPage(() => import("@/pages/SharePage")) },
          { path: "wrap-up", ...travelersPage(() => import("@/pages/WrapUpPage")) },
          { path: "approvals", ...travelersPage(() => import("@/pages/ApprovalsPage")) },
          { path: "people", ...travelersPage(() => import("@/pages/PeoplePage")) },
          { path: "history", ...travelersPage(() => import("@/pages/HistoryPage")) },
          { path: "look", ...travelersPage(() => import("@/pages/LookPage")) },
          // Settings (roadmap U.4, D.16): a short list, and its four places (display, notifications, trip, account) at addresses of
          // their own, all the one page. People, History, Look and the profile open from "trip".
          { path: "settings", ...page(() => import("@/pages/SettingsPage")) },
          ...SETTINGS_SECTIONS.map((s) => ({ path: s.to.slice(1), ...page(() => import("@/pages/SettingsPage")) })),
          { path: "profile", ...travelersPage(() => import("@/pages/ProfilePage")) },
          // The old Family page: its address, and the links people kept, now open People.
          { path: "family", element: <Navigate to="/people" replace /> },
          // Every markdown page by slug (/prepare/apps, /hotels/shortlist…), else 404
          { path: "*", element: <DocRoute /> },
        ],
      },
    ],
  },
];

export const router = createBrowserRouter(routes);
