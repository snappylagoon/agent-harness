/**
 * `speech status | download | download-cancel | remove | consent`: dictation (docs/API_SERVER.md, "Speech"). `status` lists the local models and needs the scope
 * speech:read; `download [model]` (only with --consent: the size, licence and source are shown by `status`), `download-cancel [model]`, `remove <model>` and
 * `consent` need speech:write. Starting and feeding a dictation is
 * the app's job (audio frames over the socket); the CLI has no microphone.
 */
import type { AgentClient } from "@agent-harness/client-sdk";

import { UsageError } from "../Args";
import { flag } from "../Command";
import type { Command } from "../Command";
import { renderTable } from "../Format";

/** The model part of `speech.status`, as the client returns it. */
type ModelStatus = Awaited<ReturnType<AgentClient["speech"]["status"]>>["modelState"];

const mb = (bytes: number): string => `${Math.round(bytes / 1_000_000)} MB`;
const stateText = (model: ModelStatus): string => `${model.state}${model.percent === null ? "" : ` ${model.percent}%`}${model.reason === null ? "" : ` (${model.reason})`}`;

const modelFlag = flag("model", "string", "The transcription model address, provider:model (default local:parakeet-tdt-v3)", { value: "<address>" });

const modelLine = (model: ModelStatus): string => `model ${model.state}${model.percent === null ? "" : ` ${model.percent}%`}${model.error === null ? "" : ` (${model.error})`}`;

const status: Command = {
  path: ["speech", "status"],
  summary: "Whether this device has the local engine (platform, engine, why not), the local models with quality, size, languages, licence and download state, and where the audio of a model goes",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [modelFlag],
  examples: ["agha speech status", "agha speech status --model openai:whisper-1 --json"],
  async run(ctx) {
    const model = ctx.flags.string("model");
    const result = await ctx.client.speech.status(model === undefined ? {} : { model });
    ctx.print(result, () =>
      [
        renderTable(
          ["field", "value"],
          [
            ["available", result.availability.available ? "yes" : `no (${result.availability.reason ?? "unknown"})`],
            ["platform", `${result.availability.platform} ${result.availability.arch}`],
            ["engine", result.engine],
            ["backend", `${result.backend.active ?? "not loaded"}${result.backend.useGpu ? " (GPU asked)" : ""}${result.backend.gpuFallback === null ? "" : ` (GPU failed: ${result.backend.gpuFallback})`}`],
            ["destination", `${result.destination.state} (${result.destination.model})`],
          ],
        ),
        renderTable(
          ["model", "quality", "size", "languages", "state", "licence"],
          result.models.map((model) => [
            `${model.id}${model.recommended ? " (recommended)" : ""}`,
            model.quality,
            mb(model.sizeBytes),
            model.languages.length > 3 ? `${model.languages.length} languages` : model.languages.join(", "),
            stateText(model.status),
            model.licence,
          ]),
        ),
      ].join("\n\n"),
    );
  },
};

const download: Command = {
  path: ["speech", "download"],
  summary: "Download a local speech model (default parakeet-tdt-v3; needs --consent: it is fetched from the source `speech status` shows); a repeat answers the current state",
  usage: "[<model-id>]",
  min: 0,
  max: 1,
  client: true,
  flags: [flag("consent", "boolean", "You agree to the download (size, licence and source as `speech status` shows)")],
  examples: ["agha speech download --consent", "agha speech download parakeet-tdt-v3 --consent"],
  async run(ctx) {
    if (!ctx.flags.bool("consent")) {
      throw new UsageError("the download needs your consent: run `agha speech status` to see the size, licence and source, then add --consent");
    }
    const modelId = ctx.args[0];
    const result = await ctx.client.speech.download({ consent: true, ...(modelId === undefined ? {} : { modelId }) });
    ctx.print(result, () => modelLine(result));
  },
};

const downloadCancel: Command = {
  path: ["speech", "download-cancel"],
  summary: "Cancel a running model download (default parakeet-tdt-v3; the partial file is removed)",
  usage: "[<model-id>]",
  min: 0,
  max: 1,
  client: true,
  flags: [],
  examples: ["agha speech download-cancel"],
  async run(ctx) {
    const modelId = ctx.args[0];
    const result = await ctx.client.speech.downloadCancel(modelId === undefined ? {} : { modelId });
    ctx.print(result, () => modelLine(result));
  },
};

const remove: Command = {
  path: ["speech", "remove"],
  summary: "Delete a downloaded local speech model (a running download of it is cancelled instead)",
  usage: "<model-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [],
  examples: ["agha speech remove parakeet-tdt-v3"],
  async run(ctx) {
    const result = await ctx.client.speech.modelRemove({ modelId: ctx.args[0]! });
    ctx.print(result, () => modelLine(result));
  },
};

const consent: Command = {
  path: ["speech", "consent"],
  summary: "Agree (or with --revoke no longer agree) to send dictation audio to a remote transcription model; a local address always answers granted",
  usage: "<address>",
  min: 1,
  max: 1,
  client: true,
  flags: [flag("revoke", "boolean", "Withdraw the consent for this address")],
  examples: ["agha speech consent openai:whisper-1", "agha speech consent openai:whisper-1 --revoke"],
  async run(ctx) {
    const result = await ctx.client.speech.consent({ model: ctx.args[0]!, granted: !ctx.flags.bool("revoke") });
    ctx.print(result, () => `${result.model}: ${result.granted ? "granted" : "not granted"}`);
  },
};

export const SPEECH_COMMANDS: readonly Command[] = [status, download, downloadCancel, remove, consent];
