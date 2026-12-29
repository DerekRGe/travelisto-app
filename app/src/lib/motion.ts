import { prefersReducedMotion } from "./reduce-motion";

/** Scroll behaviour that respects "reduce motion": instant when the person asked for less animation. */
export const scrollBehavior = (): ScrollBehavior => (prefersReducedMotion() ? "auto" : "smooth");
