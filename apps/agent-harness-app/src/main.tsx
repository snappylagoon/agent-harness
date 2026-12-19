import { createRoot } from "react-dom/client";

import { Boot } from "./Boot";
import { installLayoutFlush } from "./features/layout/LayoutStore";
import { installAttribution } from "./modules/Attribution";
import { registerBundledUiModules } from "./modules/BundledModules";
import { installHostObject } from "./modules/HostObject";
import { ErrorBoundary } from "./lib/ErrorBoundary";
import { clientReporter, installClientReporting } from "./lib/ClientReport";
import { installFreezeProbe } from "./lib/FreezeProbe";
import { installResizeProbe, reportMessage } from "./lib/ResizeProbe";
import { ClientEventKind } from "@agent-harness/protocol";
import { hydratePluginState } from "./lib/PluginState";
// `index.css` is Tailwind and the theme tokens: the whole stylesheet (screens use utilities and the components in src/components/ui).
import "./index.css";

const root = document.getElementById("root");
if (root === null) {
  throw new Error("index.html has no #root");
}
// A UI module reads the host object when it loads and its stray errors are attributed to its plugin: both before the first render.
installHostObject();
installAttribution();
registerBundledUiModules();
// Long tasks, window errors and unhandled rejections go to the host log (batched, at most 20 a minute, no content): docs/LOGGING.md.
installClientReporting(window);
installResizeProbe(window, (options, report) => clientReporter.report({ kind: ClientEventKind.ResizeProbe, name: options.target, ms: report.p95, message: reportMessage(report) }));
// The turn-boundary freeze probe (docs/FREEZE.md): inert until `window.__freezeProbe.start()`.
installFreezeProbe(window);
// The dock's layout is written about 500 ms after a change: a close or a reload inside that wait must not lose it.
installLayoutFlush(window, document);
// The saved window state (the flag, the layout, the chat the app was left on) is read from its durable copy first. No StrictMode: its double mount would start the sidecar twice in development.
void hydratePluginState().then(() =>
  createRoot(root).render(
    <ErrorBoundary>
      <Boot />
    </ErrorBoundary>,
  ),
);
