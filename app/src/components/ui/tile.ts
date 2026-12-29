/**
 * One large action in a row of four (trip Home, the trip stop sheet): Directions, Went, Paid, Photo. At least 56px
 * tall, icon over a short label. PaidButton and PhotoButton use it for `variant="tile"`.
 *   <button className={ACTION_TILE}><Navigation size={TILE_ICON} aria-hidden />Directions</button>
 */
export const ACTION_TILE =
  "press flex min-h-16 min-w-0 flex-col items-center justify-center gap-1 rounded-xl bg-sunken px-1.5 py-2 text-center text-meta leading-tight font-medium text-ink transition-colors duration-(--motion-fast) hover:bg-line disabled:opacity-50";
export const TILE_ICON = 22;
