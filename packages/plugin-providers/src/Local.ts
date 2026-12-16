import { definePlugin } from "@agent-harness/kernel";
import { z } from "zod";

import { TRANSCRIBE_CPP } from "@agent-harness/core/bindings/index";
import type { LocalTranscriber } from "@agent-harness/core/LocalTranscriber";
import { serveProtocols } from "./Serve";

/** A plugin row is just `module` and `enabled`: the provider row of `config/model_providers.yaml` has an empty `connection`. */
export const LocalOptionsSchema = z.strictObject({});
export type LocalOptions = z.input<typeof LocalOptionsSchema>;

/**
 * The local speech-to-text binding as one `providers` entry per provider row with protocol `transcribe_cpp` (`local`, model
 * `whisper-tiny`). The engine is the host's: it provides the `localTranscriber` kernel service, read when a call needs it (it
 * may appear after this plugin applies). With no such service a call answers `speech_not_available`.
 */
export default definePlugin<LocalOptions>({
  name: "provider-local",
  inject: ["providers"],
  apply(ctx, raw) {
    LocalOptionsSchema.parse(raw ?? {});
    serveProtocols(ctx, [TRANSCRIBE_CPP], () => "Local transcription", undefined, {
      localTranscriber: () => ctx.get("localTranscriber" as never) as LocalTranscriber | undefined,
    });
  },
});
