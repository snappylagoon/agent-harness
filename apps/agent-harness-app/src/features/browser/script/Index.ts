/**
 * The bundle entry: `scripts/BuildBrowserDriver.ts` bundles this file into `src-tauri/src/browser/driver/driver_script.js`. Running it installs the bridge
 * on the page's window (once: a second injection finds the first and does nothing). Nothing is exported; the page-visible surface is the
 * non-enumerable `window[Symbol.for("agent-harness.driver")]`.
 */
import { installDriver } from "./Bridge";

installDriver(window);
