import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";

import { APP_CONTRACT } from "../slots/Slots";
import { moduleComponents } from "./Components";

// The object every UI module reads (`globalThis.__AGENT_HARNESS_UI__`, docs/specs/UI_PLUGINS_PLAN.md 4.3): the app's own React (a module must never
// bring a second one), the JSX runtime and the curated components. A module is built so that its `react` and `@agent-harness/ui-sdk` imports read this
// object (packages/ui-sdk Build). It is installed once, before the first plugin entry renders, and cannot be replaced or changed.
// The per-entry `api` (client, navigate, toast, theme, store) is not here: it is built for each entry in `ModuleEntry`.

export const HOST_KEY = "__AGENT_HARNESS_UI__";

export type HostObject = {
  readonly contract: number;
  readonly react: typeof React;
  readonly jsxRuntime: typeof jsxRuntime;
  readonly ui: Readonly<Record<string, unknown>>;
};

/** Install the host object. Idempotent: a second call returns the one already there. */
export function installHostObject(): HostObject {
  const existing = (globalThis as Record<string, unknown>)[HOST_KEY];
  if (existing !== undefined) {
    return existing as HostObject;
  }
  const host: HostObject = Object.freeze({ contract: APP_CONTRACT, react: React, jsxRuntime, ui: Object.freeze({ ...moduleComponents }) });
  Object.defineProperty(globalThis, HOST_KEY, { value: host, writable: false, configurable: false, enumerable: false });
  return host;
}
