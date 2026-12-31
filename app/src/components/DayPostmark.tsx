/**
 * The day, stamped: a postmark with the day, the place and the date, over the line the day drew between its stops. Shown when a day is
 * wrapped up (pages/WrapUpPage.tsx). `lands`: the line draws and the stamp comes down on it, once; without it both are simply there.
 * A picture only: the page says the same in words, and nothing waits for it.
 *
 *   <DayPostmark day="Day 4" place="Sintra" date="12 Feb 2027" points={[{ lat, lng }, …]} lands />
 */
import clsx from "clsx";

const W = 320;
const H = 168;
const PAD = 26;
/** Where the stamp sits, and its size. */
const CX = 218;
const CY = 84;
const R = 62;

export interface GeoPoint {
  lat: number;
  lng: number;
}

/** The stops' places fitted into the picture, north up; a gentle road when there are too few to make a line. */
export function routePoints(points: readonly GeoPoint[]): [number, number][] {
  const spread = points.filter((p, i) => i === 0 || p.lat !== points[i - 1].lat || p.lng !== points[i - 1].lng);
  if (spread.length < 2) return [[PAD, 128], [96, 92], [168, 116], [W - PAD, 48]];
  const mid = spread.reduce((a, p) => a + p.lat, 0) / spread.length;
  const flat = spread.map((p) => [p.lng * Math.cos((mid * Math.PI) / 180), -p.lat] as const);
  const xs = flat.map((p) => p[0]);
  const ys = flat.map((p) => p[1]);
  const [x0, y0] = [Math.min(...xs), Math.min(...ys)];
  const [w, h] = [Math.max(...xs) - x0, Math.max(...ys) - y0];
  const k = Math.min((W - 2 * PAD) / (w || 1e-9), (H - 2 * PAD) / (h || 1e-9));
  const [dx, dy] = [(W - w * k) / 2, (H - h * k) / 2];
  return flat.map(([x, y]) => [Math.round((dx + (x - x0) * k) * 10) / 10, Math.round((dy + (y - y0) * k) * 10) / 10]);
}

/** A name as wide as the stamp allows: smaller letters for a longer one. */
const nameSize = (s: string) => Math.max(8, Math.min(17, (R * 1.62) / Math.max(1, s.length * 0.62)));

export function DayPostmark({ day, place, date, points, lands }: { day: string; place?: string; date: string; points: readonly GeoPoint[]; lands: boolean }) {
  const line = routePoints(points);
  const name = (place || day).toUpperCase();
  return (
    <svg viewBox={`0 0 ${W} ${H}`} aria-hidden data-lands={lands ? "" : undefined} className={clsx("day-postmark w-full max-w-sm text-accent", lands && "day-postmark-lands")}>
      <polyline className="day-route" pathLength={1} points={line.map((p) => p.join(",")).join(" ")} fill="none" stroke="var(--line-strong)" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" />
      {line.map(([x, y], i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the line's points, in order, never reordered
        <circle key={i} cx={x} cy={y} r={4.5} fill="var(--paper)" stroke="var(--line-strong)" strokeWidth={2.5} />
      ))}
      <g className="day-stamp" style={{ transformOrigin: `${CX}px ${CY}px` }}>
        <circle cx={CX} cy={CY} r={R} fill="var(--paper)" fillOpacity={0.88} stroke="currentColor" strokeWidth={2.5} />
        <circle cx={CX} cy={CY} r={R - 6} fill="none" stroke="currentColor" strokeWidth={1.25} />
        {/* The cancelling lines run off the stamp's edge, as on a card that went through the post. */}
        {[-16, -4, 8, 20].map((y) => (
          <path key={y} d={`M${CX - R - 78} ${CY + y} q 9 -7 18 0 t 18 0 t 18 0 t 18 0`} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" />
        ))}
        <g fill="currentColor" textAnchor="middle" fontFamily="ui-sans-serif, system-ui, -apple-system, sans-serif">
          {place && (
            <text x={CX} y={CY - 24} fontSize={12} fontWeight={600}>
              {day}
            </text>
          )}
          <text x={CX} y={CY + 5} fontSize={nameSize(name)} fontWeight={800} letterSpacing={0.6}>
            {name}
          </text>
          <text x={CX} y={CY + 30} fontSize={12} fontWeight={600}>
            {date}
          </text>
        </g>
      </g>
    </svg>
  );
}
