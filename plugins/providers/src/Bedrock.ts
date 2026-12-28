import { definePlugin } from "@agent-harness/plugin-sdk";
import { z } from "zod";

import { BEDROCK_CONVERSE } from "@agent-harness/plugin-sdk";
import { serveProtocols } from "./Serve";

export const BedrockOptionsSchema = z.strictObject({});
export type BedrockOptions = z.input<typeof BedrockOptionsSchema>;

export default definePlugin<BedrockOptions>({
  name: "provider-bedrock",
  inject: ["providers"],
  capabilities: [],
  apply(ctx, raw) {
    BedrockOptionsSchema.parse(raw ?? {});
    serveProtocols(ctx, [BEDROCK_CONVERSE], (connection) => `Bedrock Converse in ${String(connection["region"])}`);
  },
});
