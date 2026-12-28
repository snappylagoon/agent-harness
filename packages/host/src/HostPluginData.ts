import type * as Data from "@agent-harness/plugin-data";

/** Narrow host-owned capability over the plugin-data change-event conversion. */
export type HostPluginData = {
  readonly toChangeEvent: typeof Data.toChangeEvent;
};
