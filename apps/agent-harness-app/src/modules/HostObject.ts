import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";

import { APP_CONTRACT } from "../slots/Slots";
import { moduleComponents } from "./Components";


export const HOST_KEY = "__AGENT_HARNESS_UI__";

export type HostObject = {
  readonly contract: number;
  readonly react: typeof React;
  readonly jsxRuntime: typeof jsxRuntime;
  readonly ui: Readonly<Record<string, unknown>>;
};

export function installHostObject(): HostObject {
  const existing = (globalThis as Record<string, unknown>)[HOST_KEY];
  if (existing !== undefined) {
    return existing as HostObject;
  }
  const host: HostObject = Object.freeze({ contract: APP_CONTRACT, react: React, jsxRuntime, ui: Object.freeze({ ...moduleComponents }) });
  Object.defineProperty(globalThis, HOST_KEY, { value: host, writable: false, configurable: false, enumerable: false });
  return host;
}
