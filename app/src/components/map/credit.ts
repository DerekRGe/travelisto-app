/**
 * The map's credit is a licence requirement, so it is never removed. It starts open, in words; where those words would cover a good
 * part of a small map (large text: roadmap D.18b) it folds into MapLibre's "i" button, which opens it again. A person's own tap on
 * the button is left alone from then on. Returns the stop function.
 */
const CREDIT_MAX_SHARE = 0.08; // of the map's area (at the normal text size it is at most about 4.5%)
export function keepCreditSmall(host: HTMLElement | null): () => void {
  const credit = host?.querySelector<HTMLElement>(".maplibregl-ctrl-attrib");
  if (!host || !credit || typeof ResizeObserver === "undefined") return () => {};
  let touched = false;
  const touch = () => (touched = true);
  credit.querySelector("summary")?.addEventListener("click", touch);
  const check = () => {
    if (touched || !credit.classList.contains("maplibregl-compact-show")) return;
    const c = credit.getBoundingClientRect();
    const m = host.getBoundingClientRect();
    if (m.width * m.height > 0 && (c.width * c.height) / (m.width * m.height) > CREDIT_MAX_SHARE) credit.classList.remove("maplibregl-compact-show");
  };
  const watch = new ResizeObserver(check);
  watch.observe(credit);
  watch.observe(host);
  check();
  return () => {
    watch.disconnect();
    credit.querySelector("summary")?.removeEventListener("click", touch);
  };
}
