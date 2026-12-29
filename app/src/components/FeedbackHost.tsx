/**
 * "Send feedback" inside a trip (roadmap U.7): ONE form for the whole app, opened from the sidebar's Feedback row, the phone's More page, the Settings page and the
 * keyboard (Alt + Shift + F), so no page carries a button of its own. The Shell mounts the provider once; anything below it calls `useFeedback().open()`.
 *
 * The form is filled in with where the person is: the route PATTERN (never the address), the page's name (the nav label), and the id of the
 * open item when a sheet is open. A traveler's report goes through the write queue (so it waits on the phone while offline); a follower may not
 * write, so theirs is sent directly. The Worker keeps it and makes the issue (worker/feedback.ts).
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useParams } from "react-router";
import { ALL_NAV_ITEMS } from "@/app/nav";
import { useBackClose } from "@/components/Dialog";
import { FeedbackDialog, FeedbackError, type FeedbackSend } from "@/components/FeedbackDialog";
import { lang, t } from "@/i18n";
import { openItemForFeedback } from "@/lib/feedback-item";
import { feedbackWrite, sendFeedbackDirect } from "@/lib/feedback-write";
import { routePattern, type Where } from "@/lib/feedback-context";
import { usePeople } from "@/lib/people";
import { ApiError } from "@/lib/people-api";

type Open = (attachPage?: boolean) => void;
const Ctx = createContext<Open | null>(null);

/** Open the feedback form (the page the person is on attached unless `attachPage` is false). Null outside the Shell. */
export const useFeedback = (): Open | null => useContext(Ctx);

/** The shortcut that opens the form from anywhere. By key code, so a Mac's Option does not change the letter. */
export const isFeedbackShortcut = (e: Pick<KeyboardEvent, "altKey" | "shiftKey" | "ctrlKey" | "metaKey" | "code">): boolean => e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && e.code === "KeyF";

/** A page's name: the app's own label for its route, or for the section it is in; nothing for a page that has no nav entry. */
function pageName(route: string): string | undefined {
  const exact = ALL_NAV_ITEMS.find((i) => i.to === route);
  if (exact) return exact.label;
  const first = `/${route.split("/")[1] ?? ""}`;
  return ALL_NAV_ITEMS.find((i) => i.to === first)?.label;
}

export function FeedbackProvider({ children }: { children: React.ReactNode }) {
  const people = usePeople();
  const params = useParams();
  const [state, setState] = useState<{ where: Where; attach: boolean } | null>(null);
  const { pathname } = useLocation();
  const live = useRef({ people, pathname, params });
  live.current = { people, pathname, params };

  const open = useCallback<Open>((attachPage = true) => {
    const { people: p, pathname: at, params: values } = live.current;
    const route = routePattern(at, values);
    const page = pageName(route);
    const item = openItemForFeedback();
    setState({
      attach: attachPage,
      where: {
        area: "trip",
        route,
        ...(page ? { page } : {}),
        ...(item ? { item } : {}),
        role: p.isFamily ? "follower" : p.viewer?.admin ? "owner" : "traveler",
        lang: lang(),
      },
    });
  }, []);
  const close = useCallback(() => setState(null), []);
  useBackClose(state !== null, close);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isFeedbackShortcut(e)) return;
      e.preventDefault();
      open(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const send = useCallback<FeedbackSend>(
    async (body) => {
      const p = live.current.people;
      try {
        if (p.canWrite) return (await p.write(feedbackWrite, { body })).queued ? "queued" : "sent";
        if (!navigator.onLine) throw new FeedbackError("offline");
        await sendFeedbackDirect(body);
        return "sent";
      } catch (e) {
        if (e instanceof FeedbackError) throw e;
        if (e instanceof ApiError && e.code === "daily_limit") throw new FeedbackError("limit");
        throw new FeedbackError(navigator.onLine ? "failed" : "offline");
      }
    },
    [],
  );

  const value = useMemo(() => open, [open]);
  return (
    <Ctx value={value}>
      {children}
      <FeedbackDialog words={t.feedback} open={state !== null} onClose={close} where={state?.where ?? { area: "trip", role: "traveler", lang: "en" }} attachPage={state?.attach ?? true} send={send} />
    </Ctx>
  );
}
