import { definePlugin } from "@agent-harness/kernel";
import { z } from "zod";

import { BEDROCK_CONVERSE } from "@agent-harness/core/bindings/index";
import { serveProtocols } from "./Serve";

/** A plugin row is just `module` and `enabled`: where Bedrock is served (region, profile) is the `connection` of each provider row. */
export const BedrockOptionsSchema = z.strictObject({});
export type BedrockOptions = z.input<typeof BedrockOptionsSchema>;

/**
 * The Bedrock Converse binding, one `providers` entry per provider row of `config/model_providers.yaml` with protocol
 * `bedrock_converse` (`bedrock-eu`, `bedrock-us` and the regions the file adds). Credentials stay the ambient AWS chain (or the
 * row's `connection.profile`); nothing is built until a call needs it.
 */
export default definePlugin<BedrockOptions>({
  name: "provider-bedrock",
  inject: ["providers"],
  capabilities: [],
  apply(ctx, raw) {
    BedrockOptionsSchema.parse(raw ?? {});
    serveProtocols(ctx, [BEDROCK_CONVERSE], (connection) => `Bedrock Converse in ${String(connection["region"])}`);
  },
});
