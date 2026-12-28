import type * as Plugins from "@agent-harness/plugin-ui/Plugins";
import type * as Store from "@agent-harness/plugin-ui/Store";

/** Narrow host-owned capability over the UI plugins plugin's facts, validation and store operations. */
export type HostUiPlugins = {
  readonly dirEnv: typeof Store.UI_PLUGINS_DIR_ENV;
  readonly facts: typeof Plugins.uiHostFacts;
  readonly validateFolder: typeof Store.validateFolder;
  readonly validateFiles: typeof Store.validateFiles;
  readonly install: typeof Store.installPlugin;
  readonly list: typeof Store.listPlugins;
  readonly read: typeof Store.readPlugin;
  readonly restore: typeof Store.restoreSnapshot;
  readonly setStatus: typeof Store.setStatus;
  readonly snapshotOf: typeof Store.snapshotOf;
};
