import "./resume-boot"; // first: puts the address back before the router reads it
import { bootTripSettings } from "./boot";
import { bootDevTools } from "./lib/dev-tools";

// The trip's settings come first; the app is imported only once they are installed (src/boot.ts).
bootTripSettings()
  // The local preview's panel and chosen day (src/lib/dev-tools.ts). Only the dev server can have one (vite.config.ts passes DEV_PANEL on `serve`
  // only), so a build neither asks nor carries the code: the call is removed from production bundles.
  .then(() => (import.meta.env.DEV ? bootDevTools() : undefined))
  .then(() => import("./app-main"))
  .catch(() => {
    // No settings from the network and none saved: nothing can be shown for a trip. Plain DOM, no app code.
    const root = document.getElementById("root");
    if (!root) return;
    const box = document.createElement("div");
    box.style.cssText = "max-width:24rem;margin:20vh auto;padding:0 1rem;font:16px/1.5 system-ui,sans-serif;text-align:center";
    const p = document.createElement("p");
    p.textContent = "This trip could not be loaded. Check your connection and try again.";
    const b = document.createElement("button");
    b.textContent = "Try again";
    b.style.cssText = "font:inherit;padding:.5rem 1rem";
    b.onclick = () => location.reload();
    box.append(p, b);
    root.replaceChildren(box);
  });
