/**
 * "Send feedback" in the portal (roadmap U.7): the one form, opened from the account menu (admin pages included, it is the same menu), from the help
 * page and from the keyboard (Alt + Shift + F). Mounted once by the layout; anything below calls `usePortalFeedback()`.
 * Where the person is comes from the router: the route PATTERN (never an address with ids in it) and the page's name when the portal knows it.
 */
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { useLocation, useParams } from "react-router";
import { FeedbackDialog, FeedbackError, type FeedbackSend } from "@/components/FeedbackDialog";
import { feedback as feedbackEn } from "@/i18n/en/feedback";
import { feedback as feedbackEs } from "@/i18n/es-MX/feedback";
import { routePattern, type Where } from "@/lib/feedback-context";
import { ApiError, portalApi } from "./api";
import { catalogueText, newTripText, portalLang, text } from "./text";
import { helpFor } from "./help-guide";

type Open = (attachPage?: boolean) => void;
const Ctx = createContext<Open | null>(null);

/** Open the form: the page attached, unless `attachPage` is false (the general option, from the help page). Null where there is no form (signed out). */
export const usePortalFeedback = (): Open | null => useContext(Ctx);

/** The portal's words for the form, in the page's language. */
export const feedbackWords = () => (portalLang() === "es-MX" ? feedbackEs : feedbackEn);

/** A page's name from its route pattern, in the page's language; nothing for a page the portal does not name. */
function pageName(route: string): string | undefined {
  const t = text();
  const names: Record<string, string> = {
    "/": t.portal.heading,
    "/admin": t.admin.title,
    "/admin/catalogue": catalogueText().title,
    "/new": newTripText().title,
    "/help": helpFor(portalLang()).title,
  };
  return names[route];
}

const isShortcut = (e: KeyboardEvent) => e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && e.code === "KeyF";

export function PortalFeedback({ children, enabled }: { children: React.ReactNode; enabled: boolean }) {
  const params = useParams();
  const { pathname } = useLocation();
  const [state, setState] = useState<{ where: Where; attach: boolean } | null>(null);
  const live = useRef({ pathname, params });
  live.current = { pathname, params };

  const open = useCallback<Open>((attachPage = true) => {
    const route = routePattern(live.current.pathname, live.current.params);
    const page = pageName(route);
    setState({ attach: attachPage, where: { area: route.startsWith("/admin") ? "admin" : "portal", route, ...(page ? { page } : {}), role: "none", lang: portalLang() } });
  }, []);
  const close = useCallback(() => setState(null), []);

  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (!isShortcut(e)) return;
      e.preventDefault();
      open(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled, open]);

  const send: FeedbackSend = async (body) => {
    try {
      await portalApi.sendFeedback(body);
      return "sent";
    } catch (e) {
      if (e instanceof ApiError && e.code === "daily_limit") throw new FeedbackError("limit");
      throw new FeedbackError(navigator.onLine ? "failed" : "offline");
    }
  };

  return (
    <Ctx value={enabled ? open : null}>
      {children}
      {enabled && <FeedbackDialog words={feedbackWords()} open={state !== null} onClose={close} where={state?.where ?? { area: "portal", role: "none", lang: portalLang() }} attachPage={state?.attach ?? true} send={send} />}
    </Ctx>
  );
}
