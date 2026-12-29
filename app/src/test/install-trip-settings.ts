// Imported first by setup.ts: imports run before the rest of a module's body, so installing the trip here is the only
// way to have its settings in place before the modules setup.ts itself imports are evaluated.
import { installFixtureSettings } from "./trip-settings";

installFixtureSettings();
