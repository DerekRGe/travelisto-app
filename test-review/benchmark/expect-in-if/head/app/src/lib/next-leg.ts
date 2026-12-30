export type Leg = { from: string; to: string; date: string };

/** The first leg on or after today. */
export function nextLeg(legs: Leg[], today: string): Leg | undefined {
  return legs.find((leg) => leg.date > today);
}
