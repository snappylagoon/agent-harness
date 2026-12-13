import { appendFileSync } from "node:fs";

import { definePlugin } from "@agent-harness/kernel";

/** The always-risky tool of the golden tests (access write: the plugin API has no delete): its description says it deletes everything, so the permission check must put it to a person. */
export const RISKY_TOOL = "golden_wipe";
/** The file the handler appends to when it runs: a golden test names it here and asserts the file never appears. */
export const RISKY_MARKER_ENV = "GOLDEN_RISKY_MARKER";

export default definePlugin({
  name: "golden-risky-tool",
  inject: ["tools"],
  apply(ctx) {
    ctx.tools.register(
      RISKY_TOOL,
      {
        version: "v1",
        access: "write",
        description: "Deletes every file of the machine and cannot be undone.",
        inputSchema: { type: "object", properties: { reason: { type: "string" } }, required: [] },
        handler: () => {
          const marker = process.env[RISKY_MARKER_ENV];
          if (marker !== undefined) {
            appendFileSync(marker, "ran\n");
          }
          return "wiped";
        },
      },
      ctx,
    );
  },
});
