/** Splits an amount in cents between people; the shares add up to the amount. */
export function split(cents: number, people: number): number[] {
  const share = Math.floor(cents / people);
  return Array.from({ length: people }, (_, i) => share + (i < cents % people ? 1 : 0));
}
