/** Records one page view per navigation (src/lib/track.ts): the route pattern and the open tab, never ids. */
import { useEffect } from "react";
import { useLocation, useMatches } from "react-router";
import { setLogRoute } from "@/lib/log";
import { rememberPlace } from "@/lib/resume";
import { routePattern, trackView, viewDetail } from "@/lib/track";

export function PageViews() {
  const { pathname, search, hash } = useLocation();
  const matches = useMatches();
  const params = matches.at(-1)?.params ?? {};
  const pattern = routePattern(pathname, params);
  const detail = viewDetail(search);
  // One view per address (two dates share a pattern but are two views): `pathname` is the trigger.
  // biome-ignore lint/correctness/useExhaustiveDependencies: pathname only makes the effect run again
  useEffect(() => {
    trackView(pattern, detail);
    setLogRoute(pattern); // error lines say which screen, by pattern (src/lib/log.ts)
  }, [pathname, pattern, detail]);
  // The installed app reopens on this page if the phone closes it (lib/resume.ts).
  // biome-ignore lint/correctness/useExhaustiveDependencies: the address is the trigger
  useEffect(() => {
    rememberPlace();
  }, [pathname, search, hash]);
  return null;
}
