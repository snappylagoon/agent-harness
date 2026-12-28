import { definePlugin } from "@agent-harness/plugin-sdk";
import { z } from "zod";

import { TRANSCRIBE_CPP, type LocalTranscriber } from "@agent-harness/plugin-sdk";
import { serveProtocols } from "./Serve";

export const LocalOptionsSchema = z.strictObject({});
export type LocalOptions = z.input<typeof LocalOptionsSchema>;

export default definePlugin<LocalOptions>({
  name: "provider-local",
  inject: ["providers"],
  capabilities: [],
  apply(ctx, raw) {
    LocalOptionsSchema.parse(raw ?? {});
    serveProtocols(ctx, [TRANSCRIBE_CPP], () => "Local transcription", undefined, {
      localTranscriber: () => ctx.get("localTranscriber" as never) as LocalTranscriber | undefined,
    });
  },
});
