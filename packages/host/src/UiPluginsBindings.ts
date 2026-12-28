import { uiHostFacts } from "@agent-harness/plugin-ui/Plugins";
import {
  UI_PLUGINS_DIR_ENV,
  installPlugin,
  listPlugins,
  readPlugin,
  restoreSnapshot,
  setStatus,
  snapshotOf,
  validateFiles,
  validateFolder,
} from "@agent-harness/plugin-ui/Store";

import type { HostUiPlugins } from "./HostUiPlugins";

/** The host composition root wiring the concrete UI plugins store and facts into HostUiPlugins. */
export const hostUiPlugins = {
  dirEnv: UI_PLUGINS_DIR_ENV,
  facts: uiHostFacts,
  validateFolder,
  validateFiles,
  install: installPlugin,
  list: listPlugins,
  read: readPlugin,
  restore: restoreSnapshot,
  setStatus,
  snapshotOf,
} satisfies HostUiPlugins;
