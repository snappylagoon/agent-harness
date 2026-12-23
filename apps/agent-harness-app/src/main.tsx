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
import "./index.css";

const root = document.getElementById("root");
if (root === null) {
  throw new Error("index.html has no #root");
}
installHostObject();
installAttribution();
registerBundledUiModules();
installClientReporting(window);
installResizeProbe(window, (options, report) => clientReporter.report({ kind: ClientEventKind.ResizeProbe, name: options.target, ms: report.p95, message: reportMessage(report) }));
installFreezeProbe(window);
installLayoutFlush(window, document);
void hydratePluginState().then(() =>
  createRoot(root).render(
    <ErrorBoundary>
      <Boot />
    </ErrorBoundary>,
  ),
);
// Load the code editor while the app is idle, so the first chat that opens draws its code blocks once (CodeFence.tsx).
setTimeout(() => void import("./features/markdown/CodeFence").then((module) => module.preloadCodeEditor()), 1500);
