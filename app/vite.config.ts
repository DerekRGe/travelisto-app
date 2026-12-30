import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { cloudflare } from "@cloudflare/vite-plugin";
import { VitePWA } from "vite-plugin-pwa";
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { NONCE_PLACEHOLDER } from "./worker/headers";
import { runtimeCaching } from "./src/lib/sw-cache-rules";

/** The commit this build is from: the `version` on every log line (docs/logging.md). CI has GITHUB_SHA. */
function appVersion(): string {
  const sha = process.env.GITHUB_SHA ?? (() => {
    try {
      return execSync("git rev-parse HEAD", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
    } catch {
      return "";
    }
  })();
  return /^[0-9a-f]{7,40}$/.test(sha) ? sha.slice(0, 8) : "dev";
}

/**
 * The service worker's own importScripts files (public/sw-*.js), in load order: sw-log.js goes first, because the others
 * report their errors through its swLog() (docs/logging.md). Each is also written to /assets/ under a name that carries
 * its content's hash, and the worker imports that copy. The browser re-checks a worker's script and every script it
 * imports on each page load; at the root those checks are counted by the zone's rate limit (docs/hosting/self-hosting.md
 * "Rate limiting on your zone"), under /assets/ they are not. A changed helper changes its name, so sw.js changes with it.
 * The root copies stay: a worker installed before this still imports them until it updates.
 */
const SW_HELPERS = ["sw-log.js", "sw-content-migrate.js", "sw-push.js", "sw-share.js", "sw-pages.js"].map((name) => {
  const source = readFileSync(fileURLToPath(new URL(`./public/${name}`, import.meta.url)));
  const hash = createHash("sha256").update(source).digest("hex").slice(0, 8);
  return { source, fileName: `assets/${name.replace(/\.js$/, `-${hash}.js`)}` };
});

export default defineConfig(({ command }) => ({
  // The local preview (scripts/preview-local.ts) serves its own copy of public/ with its own built plan in it.
  ...(command === "serve" && process.env.PREVIEW_PUBLIC_DIR ? { publicDir: process.env.PREVIEW_PUBLIC_DIR } : {}),
  // Every tag Vite writes into index.html carries this placeholder as its nonce, and the page gets a
  // <meta property="csp-nonce"> that Vite's own runtime reads when it adds a stylesheet later. The Worker swaps the placeholder
  // for each response's real nonce (worker/theme-delivery.ts), so one build serves every request under a nonce policy.
  html: { cspNonce: NONCE_PLACEHOLDER },
  define: { __APP_VERSION__: JSON.stringify(command === "serve" ? "dev" : appVersion()) },
  build: {
    // The one chunk over 500 kB is MapLibre's main-thread library (~1 MB, ~280 kB gzipped). It only loads
    // on map pages, and it's precached on purpose so maps work offline. Anything else this big
    // should still warn.
    chunkSizeWarningLimit: 1100,
    // A font file stays a file, however small: inlined, its bytes would travel in the shared stylesheet to every trip, whichever fonts its
    // look names (a trip downloads only its own fonts' files). Other small assets keep Vite's default.
    assetsInlineLimit: (file) => (/\.woff2?$/.test(file) ? false : undefined),
  },
  // Two HTML entries in one build: the trip app (index.html) and the portal's own page (portal.html, src/portal/), which the Worker serves
  // on the portal host only (worker/portal.ts). Separate shells so the portal never loads the trip app's boot, settings or service worker.
  // Client environment only: the Worker's own build has no HTML entries.
  environments: {
    client: {
      build: { rollupOptions: { input: { index: fileURLToPath(new URL("./index.html", import.meta.url)), portal: fileURLToPath(new URL("./portal.html", import.meta.url)) } } },
    },
  },
  plugins: [
    react(),
    tailwindcss(),
    // Workers AI has no local version: `vite dev` (and the e2e tests) run without it, and the translate
    // endpoint says it's unavailable there. Production builds keep the binding from wrangler.jsonc.
    cloudflare({
      // A self-hoster's own configuration (or the made-up one that proves the engine builds without any one deployment's): WRANGLER_CONFIG=wrangler.example.jsonc npm run bundle.
      ...(command === "build" && process.env.WRANGLER_CONFIG ? { configPath: process.env.WRANGLER_CONFIG } : {}),
      // The local preview keeps its database, files and objects apart from the state everything else uses (scripts/preview-setup.ts PREVIEW_STATE).
      ...(command === "serve" && process.env.PREVIEW_STATE_DIR ? { persistState: { path: process.env.PREVIEW_STATE_DIR } } : {}),
      config: (worker) => {
        if (command === "serve") delete worker.ai;
        // The local preview's developer panel (`npm run preview:local`, worker/dev.ts devPanelAllowed): on only when that command asks for it,
        // so `npm run dev` and the browser suite's servers draw no panel over the pages they test.
        if (command === "serve" && process.env.DEV_PANEL === "1") worker.vars = { ...worker.vars, DEV_PANEL: "1" };
        // `npm run preview:local -- --no-assistant`: the app as a host with no assistant has it (roadmap G.9).
        if (command === "serve" && process.env.DEV_PANEL === "1" && process.env.DEV_NO_ASSISTANT === "1") worker.vars = { ...worker.vars, ASSISTANT: "none" };
        // The field guide's server (`npm run guide`) reaches no outside service: worker/dev.ts devOutboundOff, worker/log.ts outbound.
        if (command === "serve" && process.env.DEV_PANEL === "1" && process.env.DEV_NO_OUTBOUND === "1") worker.vars = { ...worker.vars, DEV_NO_OUTBOUND: "1" };
      },
    }),
    {
      name: "sw-helpers",
      apply: "build",
      generateBundle() {
        if (this.environment.name !== "client") return;
        for (const h of SW_HELPERS) this.emitFile({ type: "asset", fileName: h.fileName, source: h.source });
      },
    },
    VitePWA({
      registerType: "autoUpdate",
      injectRegister: "auto",
      // No manifest from the build: one build serves many trips, so the Worker builds each trip's own manifest and icons
      // (worker/theme-delivery.ts, GET /manifest.webmanifest, /icons/*) and index.html links them. The precache must never
      // pin one trip's manifest or icons.
      manifest: false,
      includeAssets: ["motifs/*.svg"],
      workbox: {
        // The app's JS/CSS and the pattern masks are precached. The HTML page is NOT: it differs per trip and per request
        // (a nonce, the trip's theme: worker/theme-delivery.ts), so it comes from the network and the last copy is kept
        // for offline starts (the "pages" rule below, and public/sw-pages.js). Fonts are not precached either: a build
        // carries every font a theme may name, and a trip needs only its own two, so they are cached the first time a
        // page uses them (the ".woff2" rule below) rather than every trip downloading every gallery font on install.
        globPatterns: ["**/*.{js,css,svg,png}"],
        // sw-*.js are the worker's own importScripts files (SW_HELPERS above): the browser stores them with the worker,
        // and nothing else asks for them, so precaching them only fetched each one a second time on every install
        // (docs/hosting/self-hosting.md, "Rate limiting on your zone"). registerSW.js is the page's own script and stays precached for offline starts.
        globIgnores: ["**/content/**", "**/sw-*.js"],
        // Workbox's own code goes inside sw.js, not in a second root file the browser re-checks on every page load (Q.18).
        inlineWorkboxRuntime: true,
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
        // The plugin's default is a precached index.html answering every navigation; the "pages" rule below replaces it.
        navigateFallback: null,
        cleanupOutdatedCaches: true,
        // Moves the old shared "content" cache on activate, so an upgrade in the field keeps the offline plan;
        // shows push notifications and opens their page on tap (worker/notify.ts).
        importScripts: SW_HELPERS.map((h) => h.fileName),
        runtimeCaching,
      },
      devOptions: { enabled: false },
    }),
  ],
  worker: { format: "es" },
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
}));
