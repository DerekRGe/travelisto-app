import { ArrowRight } from "lucide-react";
import { logoSvg } from "@/shared/brand-art";
import { OwnMarkSchema } from "@/shared/theme-art";
import type { PortalLook, PortalLookMode, PortalTripCard } from "@/shared/portal";
import { useState } from "react";
import { usePortal } from "./PortalApp";
import { portalApi } from "./api";
import { formatDateRange, newTripText, text } from "./text";
import { type TripWhen, tripWhen } from "./when";

const HEX = /^#[0-9a-f]{6}$/i;
const NEUTRAL: PortalLookMode = { tile: "#2a5db0", glyph: "#ffffff", paper: "#ffffff", ink: "#14181c", accent: "#2a5db0" };
/** The server sends checked colours; a card still never draws anything but a hex colour. */
const safe = (m: PortalLookMode): PortalLookMode => (Object.values(m).every((v) => HEX.test(v)) ? m : NEUTRAL);
const SEAL = /^[A-Z]{2,3}$/;
const BUILT_IN = new Set<string>(["ridge", "cloud"]);

/**
 * The trip's mark as the card draws it: the server sent a checked look, and the card checks again what reaches the SVG text: a built-in
 * drawing's id, or the look's own mark through the same schema as a stored look (src/shared/theme-art.ts), else the plain ring.
 */
function markOf(look: PortalLook): Pick<Parameters<typeof logoSvg>[0], "hero" | "own"> {
  if (look.hero === "own") {
    const own = OwnMarkSchema.safeParse(look.mark);
    return own.success ? { hero: "own", own: { mark: own.data } } : {};
  }
  return BUILT_IN.has(look.hero) ? { hero: look.hero } : {};
}

/** The trip's mark on a tile in the trip's own colours, once per mode: CSS shows the one that matches the page. */
export const mark = (look: PortalLook, mode: PortalLookMode) =>
  logoSvg({ ...(look.seal && SEAL.test(look.seal) ? { seal: look.seal } : {}), ...markOf(look), glyph: mode.glyph, tile: mode.tile, size: 44 });

/** A trip's look as custom properties, light and dark, for the card's CSS (portal.css). */
function lookVars(trip: PortalTripCard): React.CSSProperties {
  const light = safe(trip.look.light);
  const dark = safe(trip.look.dark);
  // Custom properties are set through the CSSOM (React's `style`), which the page's policy (`style-src-attr 'none'`) does not govern.
  return {
    "--tc-paper-l": light.paper,
    "--tc-ink-l": light.ink,
    "--tc-accent-l": light.accent,
    "--tc-edge-l": light.tile,
    "--tc-glyph-l": light.glyph,
    "--tc-paper-d": dark.paper,
    "--tc-ink-d": dark.ink,
    "--tc-accent-d": dark.accent,
    "--tc-edge-d": dark.tile,
    "--tc-glyph-d": dark.glyph,
  } as React.CSSProperties;
}

/** The trip's mark on its tile, once per mode: CSS shows the one that matches the page. */
function Marks({ trip }: { trip: PortalTripCard }) {
  return (
    <>
      <span className="trip-mark trip-mark-l" aria-hidden dangerouslySetInnerHTML={{ __html: mark(trip.look, safe(trip.look.light)) }} />
      <span className="trip-mark trip-mark-d" aria-hidden dangerouslySetInnerHTML={{ __html: mark(trip.look, safe(trip.look.dark)) }} />
    </>
  );
}

/** "In 74 days", "Under way" or "Ended" beside a trip; nothing when it has no dates. */
function whenText(w: TripWhen | null): string | null {
  const t = text().portal;
  if (!w) return null;
  return w.kind === "upcoming" ? t.inDays(w.days) : w.kind === "underway" ? t.underway : t.ended;
}

/**
 * One trip in a list: its mark in the trip's own colours on a plain card, its name, dates and (on a trip someone else owns that the
 * person travels on) "Traveler", and how far off it is. The whole card is the link to the trip's address.
 */
export function TripCard({ trip, today }: { trip: PortalTripCard; today: string }) {
  if (trip.status === "pending_address") return <PendingCard trip={trip} />;
  const t = text();
  const dates = trip.dates ? formatDateRange(trip.dates.start, trip.dates.end) : null;
  // Under "My trips" the owner's own need no label and a traveler's do; under "Following" every trip is followed.
  const meta = [dates ?? t.portal.noDates, trip.role === "traveler" ? t.roles.traveler : null].filter(Boolean).join(" · ");
  const when = whenText(tripWhen(trip.dates, today));
  return (
    <li>
      <a href={trip.url} className="trip-row" style={lookVars(trip)} aria-label={t.portal.openTrip(trip.name)}>
        <Marks trip={trip} />
        <span className="min-w-0 flex-1">
          <span className="trip-name">{trip.name}</span>
          <span className="trip-meta">{meta}</span>
        </span>
        {when && <span className="trip-when">{when}</span>}
      </a>
    </li>
  );
}

/**
 * The trip under way or starting soonest, at the top of the page in that trip's own colours and mark, with the days to go
 * the way the trip's own Home counts them. The first thing a person sees is the trip they are most likely to open.
 */
export function NextTripCard({ trip, today }: { trip: PortalTripCard; today: string }) {
  const t = text();
  const dates = trip.dates ? formatDateRange(trip.dates.start, trip.dates.end) : null;
  const w = tripWhen(trip.dates, today);
  const who = trip.role === "owner" ? t.portal.youOwn : trip.role === "traveler" ? t.roles.traveler : t.portal.youFollow;
  return (
    <a href={trip.url} className="next-trip" style={lookVars(trip)} aria-label={t.portal.openTrip(trip.name)}>
      <span className="next-mark">
        <Marks trip={trip} />
      </span>
      <span className="next-text">
        <span className="next-name">{trip.name}</span>
        <span className="next-meta">{[dates, who].filter(Boolean).join(" · ")}</span>
      </span>
      <span className="next-side">
        {w?.kind === "upcoming" ? (
          <span className="next-count">
            <span className="next-days">{w.days}</span>
            <span className="next-meta">{t.portal.daysToGo(w.days)}</span>
          </span>
        ) : w?.kind === "underway" ? (
          <span className="next-now">{t.portal.underway}</span>
        ) : null}
        <span className="next-open" aria-hidden>
          {t.portal.open}
          <ArrowRight size={16} />
        </span>
      </span>
    </a>
  );
}

/**
 * A trip that exists and is the person's, whose address is not attached yet (roadmap 4.1): it is listed but not a link, says why,
 * and an owner can ask again. Nothing about the address is hidden: the trip is not half-made, only not reachable yet.
 */
function PendingCard({ trip }: { trip: PortalTripCard }) {
  const t = newTripText();
  const { refresh } = usePortal();
  const [busy, setBusy] = useState(false);
  const [still, setStill] = useState(false);
  const retry = async () => {
    setBusy(true);
    setStill(false);
    try {
      const r = await portalApi.retryAddress(trip.id);
      if (r.status === "live") refresh();
      else setStill(true);
    } catch {
      setStill(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="trip-row trip-row-static flex-wrap">
      <div className="min-w-0 flex-1">
        <div className="trip-name">{trip.name}</div>
        <div className="text-meta text-ink-3">
          {t.pendingCard} · {t.pendingCardHelp}
        </div>
        {still && (
          <p role="alert" className="mt-1 text-sm problem">
            {t.pendingStill}
          </p>
        )}
      </div>
      {trip.role === "owner" && (
        <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={retry}>
          {busy ? t.pendingRetrying : t.pendingRetry}
        </button>
      )}
    </li>
  );
}
