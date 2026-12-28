import { createHash } from "node:crypto";
import type { Context } from "@agent-harness/plugin-sdk";
import { getTaskBoardBindings } from "./HostBindings";

export const TASK_BOARD_UI_PLUGIN_ID = "task-board";
export const TASK_BOARD_UI_ENTRY_ID = "tasks";
export const TASK_BOARD_UI_MODULE_FILE = "dist/index.js";
// This entry is resolved from the app bundle, so a version marker identifies the virtual module.
export const TASK_BOARD_UI_MODULE_HASH = createHash("sha256").update("task-board:bundled-v2").digest("hex").slice(0, 16);

const requiredScopes = ["issues:read", "issues:write", "sessions:read"] as const;

export function registerTaskBoardUi(ctx: Context): () => void {
  const { UI_CONTRACT } = getTaskBoardBindings();
  return ctx.ui.register(
    TASK_BOARD_UI_ENTRY_ID,
    {
      manifest: {
        slot: "app.pane",
        kind: "module",
        title: "Tasks",
        entry: TASK_BOARD_UI_MODULE_FILE,
        replaces: "tasks",
        order: 100,
        requires: {
          contract: Math.min(UI_CONTRACT, 8),
          scope: requiredScopes,
        },
      },
      status: "active",
      module: {
        plugin: TASK_BOARD_UI_PLUGIN_ID,
        file: TASK_BOARD_UI_MODULE_FILE,
        hash: TASK_BOARD_UI_MODULE_HASH,
        scope: requiredScopes,
      },
    },
    ctx,
  );
}
