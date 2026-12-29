/**
 * Import this first in a script that runs on its own (`tsx scripts/x.ts`): it installs the trip's settings from the
 * plan folder (`<content root>/trip.json`, scripts/content-root.ts) before any other module is evaluated, which is
 * the only way to have them in place for modules that are imported next. Tests do not need it: src/test/setup.ts.
 */
import { installContentRootSettings } from "./content-root";

installContentRootSettings();
