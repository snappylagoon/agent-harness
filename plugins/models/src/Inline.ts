import { definePlugin } from "@agent-harness/plugin-sdk";
import { z } from "zod";

import { parseModelFiles } from "@agent-harness/plugin-sdk";
import { registerModels } from "./Register";

export const InlineOptionsSchema = z.strictObject({
  labs: z.record(z.string(), z.unknown()).default(() => ({ labs: [] })),
  providers: z.record(z.string(), z.unknown()).default(() => ({ providers: [] })),
  user: z.record(z.string(), z.unknown()).optional(),
});
export type InlineOptions = z.input<typeof InlineOptionsSchema>;

export default definePlugin<InlineOptions>({
  name: "models-inline",
  inject: ["models"],
  capabilities: [],
  apply(ctx, raw) {
    const options = InlineOptionsSchema.parse(raw);
    const files = parseModelFiles(
      { text: JSON.stringify(options.labs), source: "models-inline labs" },
      { text: JSON.stringify(options.providers), source: "models-inline providers" },
      options.user === undefined ? undefined : { text: JSON.stringify(options.user), source: "models-inline user" },
    );
    registerModels(ctx, files);
  },
});
