/**
 * `speech status | download | download-cancel`: dictation on the device (docs/DICTATION.md). `status` needs the scope speech:read; `download` (only with
 * --consent: the size, licence and source are shown by `status`) and `download-cancel` need speech:write. Starting and feeding a dictation is
 * the app's job (audio frames over the socket); the CLI has no microphone.
 */
import type { AgentClient } from "@agent-harness/client-sdk";

import { UsageError } from "../Args";
import { flag } from "../Command";
import type { Command } from "../Command";
import { renderTable } from "../Format";

/** The model part of `speech.status`, as the client returns it. */
type ModelStatus = Awaited<ReturnType<AgentClient["speech"]["status"]>>["modelState"];

const modelLine = (model: ModelStatus): string => `model ${model.state}${model.percent === null ? "" : ` ${model.percent}%`}${model.error === null ? "" : ` (${model.error})`}`;

const status: Command = {
  path: ["speech", "status"],
  summary: "Whether this device can dictate (platform, engine, why not), the pinned model with its size, licence and source, and where the download stands",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [],
  examples: ["agha speech status", "agha speech status --json"],
  async run(ctx) {
    const result = await ctx.client.speech.status({});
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

export const SPEECH_COMMANDS: readonly Command[] = [status, download, downloadCancel];
