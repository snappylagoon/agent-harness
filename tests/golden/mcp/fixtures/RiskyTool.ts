import { appendFileSync } from "node:fs";

import { definePlugin } from "@agent-harness/kernel";

export const RISKY_TOOL = "golden_wipe";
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
