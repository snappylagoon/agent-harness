import { definePlugin } from "@agent-harness/kernel";
import { z } from "zod";

import { TRANSCRIBE_CPP, type LocalTranscriber } from "@agent-harness/core";
import { serveProtocols } from "./Serve";

/** A plugin row is just `module` and `enabled`: the provider row of `config/model_providers.yaml` has an empty `connection`. */
export const LocalOptionsSchema = z.strictObject({});
export type LocalOptions = z.input<typeof LocalOptionsSchema>;

/**
 * The local speech-to-text binding as one `providers` entry per provider row with protocol `transcribe_cpp` (`local`, model
 * the models of the speech catalogue, built by `withLocalSpeech`). The engine is the host's: it provides the `localTranscriber` kernel service, read when a call needs it (it
 * may appear after this plugin applies). With no such service a call answers `speech_not_available`.
 */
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
