// The app itself. main.tsx imports this only after the trip's settings are installed (src/boot.ts), because modules
// below read them as they load.
// Every font a theme may name (src/shared/theme.ts FONTS). A page downloads only the files its own fonts need.
import "@fontsource-variable/inter";
import "@fontsource-variable/bricolage-grotesque";
import "@fontsource-variable/hanken-grotesk";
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
import "./index.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-router/dom";
import { router } from "./app/router";
import { preloadContent } from "./lib/content";
import { installBadgeClear } from "./lib/app-badge";
import { initScrollCues } from "./lib/scrollCues";
import { installClientLog } from "./lib/log";
import { PeopleProvider } from "./lib/people";
import { ThemeProvider } from "./lib/theme";
import { CurrencyProvider } from "./lib/currency";
import { LangKeyed, LangProvider } from "./i18n";

installClientLog(); // uncaught errors and failed lazy chunks reach the worker (docs/logging.md)
preloadContent();
initScrollCues();
installBadgeClear(); // the number on the app icon goes when the app is opened

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <LangProvider>
      <ThemeProvider>
        <CurrencyProvider>
          <PeopleProvider>
            <LangKeyed>
              <RouterProvider router={router} />
            </LangKeyed>
          </PeopleProvider>
        </CurrencyProvider>
      </ThemeProvider>
    </LangProvider>
  </StrictMode>,
);
