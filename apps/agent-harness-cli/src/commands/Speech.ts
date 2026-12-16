/**
 * `speech status | download | download-cancel | consent`: dictation (docs/API_SERVER.md, "Speech"). `status` needs the scope speech:read; `download` (only with
 * --consent: the size, licence and source are shown by `status`), `download-cancel` and `consent` need speech:write. Starting and feeding a dictation is
 * the app's job (audio frames over the socket); the CLI has no microphone.
 */
import type { AgentClient } from "@agent-harness/client-sdk";

import { UsageError } from "../Args";
import { flag } from "../Command";
import type { Command } from "../Command";
import { renderTable } from "../Format";

/** The model part of `speech.status`, as the client returns it. */
type ModelStatus = Awaited<ReturnType<AgentClient["speech"]["status"]>>["modelState"];

const modelFlag = flag("model", "string", "The transcription model address, provider:model (default local:whisper-tiny)", { value: "<address>" });

const modelLine = (model: ModelStatus): string => `model ${model.state}${model.percent === null ? "" : ` ${model.percent}%`}${model.error === null ? "" : ` (${model.error})`}`;

const status: Command = {
  path: ["speech", "status"],
  summary: "Whether this device can run the local engine (platform, engine, why not), the pinned local model with its size, licence and source, where the download stands, and where the audio of a model goes",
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
      renderTable(
        ["field", "value"],
        [
          ["available", result.availability.available ? "yes" : `no (${result.availability.reason ?? "unknown"})`],
          ["platform", `${result.availability.platform} ${result.availability.arch}`],
          ["engine", result.engine],
          ["model", `${result.model.name} (${result.model.id}, ${result.model.sizeBytes} bytes, ${result.model.licence})`],
          ["source", result.model.sourceUrl],
          ["state", modelLine(result.modelState).replace(/^model /, "")],
          ["destination", `${result.destination.state} (${result.destination.model})`],
        ],
      ),
    );
  },
};

const download: Command = {
  path: ["speech", "download"],
  summary: "Download the pinned speech model (needs --consent: it is fetched from the source `speech status` shows); a repeat answers the current state",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [flag("consent", "boolean", "You agree to the download (size, licence and source as `speech status` shows)")],
  examples: ["agha speech download --consent"],
  async run(ctx) {
    if (!ctx.flags.bool("consent")) {
      throw new UsageError("the download needs your consent: run `agha speech status` to see the size, licence and source, then add --consent");
    }
    const result = await ctx.client.speech.download({ consent: true });
    ctx.print(result, () => modelLine(result));
  },
};

const downloadCancel: Command = {
  path: ["speech", "download-cancel"],
  summary: "Cancel a running model download (the partial file is removed)",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [],
  examples: ["agha speech download-cancel"],
  async run(ctx) {
    const result = await ctx.client.speech.downloadCancel({});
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

export const SPEECH_COMMANDS: readonly Command[] = [status, download, downloadCancel, consent];
