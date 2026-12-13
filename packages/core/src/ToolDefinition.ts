import { z } from "zod";

import { repr } from "./Base";

// The intersection of what providers accept as a tool name.
const NAME = /^[A-Za-z0-9_-]{1,64}$/;
const NAME_PATTERN = "^[A-Za-z0-9_-]{1,64}$";

/** One tool as declarable: what the model is told, not what runs. */
export const AiToolSchema = z
  .strictObject({
    name: z.string(),
    description: z.string().min(1),
    inputSchema: z.record(z.string(), z.unknown()),
  })
  .superRefine((tool, ctx) => {
    if (!NAME.test(tool.name)) {
      ctx.addIssue({ code: "custom", message: `tool name ${repr(tool.name)} must match ${NAME_PATTERN}` });
      return;
    }
    if (tool.inputSchema.type !== "object") {
      ctx.addIssue({
        code: "custom",
        message: `tool ${repr(tool.name)}: input_schema must be a JSON schema of type object`,
      });
    }
  })
  .readonly();
export type AiTool = z.infer<typeof AiToolSchema>;
