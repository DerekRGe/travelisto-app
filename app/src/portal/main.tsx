// The portal's entry (portal.html). Not the trip app: nothing here reads a trip's settings, registers a service worker or touches a
// trip's storage. See worker/portal.ts for how the page is delivered.
import "@fontsource-variable/inter";
import "@fontsource-variable/bricolage-grotesque";
import "@fontsource-variable/hanken-grotesk";
// The other faces a look may use, for the theme picker's preview (each file loads only when text in that face is shown).
import "@fontsource-variable/fraunces/soft.css";
import "@fontsource-variable/newsreader";
import "@fontsource-variable/lora";
import "@fontsource-variable/alegreya";
import "@fontsource-variable/bodoni-moda";
import "@fontsource-variable/bitter";
import "@fontsource-variable/unbounded";
import "@fontsource-variable/josefin-sans";
import "@fontsource-variable/big-shoulders-display";
import "@fontsource-variable/figtree";
import "@fontsource-variable/instrument-sans";
import "@fontsource-variable/m-plus-1";
import "@fontsource-variable/public-sans";
import "@fontsource-variable/nunito-sans";
import "@fontsource-variable/manrope";
import "../index.css";
import "./portal.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-router/dom";
import { createPortalRouter, PortalData } from "./PortalApp";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <PortalData>
      <RouterProvider router={createPortalRouter()} />
    </PortalData>
  </StrictMode>,
);
