import type { Context } from "@agent-harness/kernel";
import { UI_CONTRACT } from "@agent-harness/kernel";

export const TASK_BOARD_UI_PLUGIN_ID = "task-board";
export const TASK_BOARD_UI_ENTRY_ID = "tasks";
export const TASK_BOARD_UI_MODULE_FILE = "dist/index.js";
export const TASK_BOARD_UI_MODULE_HASH = "bundled-v1";

/**
 * Registers Task Board's isolated `ctx.ui` pane contribution (`task-board/tasks`).
 * Priority 100 ensures any community plugin with `replaces: "tasks"` (default priority 0)
 * still overrides Task Board's pane when installed, while disabling Task Board withdraws
 * this contribution and hides the Tasks surface.
 */
export function registerTaskBoardUi(ctx: Context): () => void {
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
          scope: ["issues:read", "issues:write", "sessions:read"],
        },
      },
      status: "active",
      module: {
        plugin: TASK_BOARD_UI_PLUGIN_ID,
        file: TASK_BOARD_UI_MODULE_FILE,
        hash: TASK_BOARD_UI_MODULE_HASH,
      },
    },
    ctx,
  );
}
