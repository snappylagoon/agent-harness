import { CliHarness } from "@agent-harness/plugin-sdk";
import type { CliHarnessOptions, IAiCliBinding } from "@agent-harness/plugin-sdk";
import { HarnessRouteError } from "./Errors";
import { AiErrorCode } from "@agent-harness/plugin-sdk";
import { nativeHarnessStateDir } from "./Support";
import type { IHarnessPluginOptions } from "./Support";

export interface ICliHarnessExtras {
  readonly ambientWhenNamed?: boolean;
  readonly signedOut?: () => Promise<boolean>;
}

export const SIGNED_OUT_MESSAGE = (name: string): string =>
  `${name} is signed out: open Settings > Harnesses and press Sign in, then run the turn again`;

function pick(options: Readonly<Record<string, unknown>>, camel: string, snake: string): unknown {
  return options[camel] ?? options[snake];
}

export function cliHarness(
  binding: IAiCliBinding & { readonly codingTools: readonly string[] },
  options: Readonly<Record<string, unknown>>,
  plugin: IHarnessPluginOptions,
  extras: ICliHarnessExtras = {},
): CliHarness {
  return new CliHarness(binding, cliHarnessConfig(binding, options, plugin, extras));
}

export function cliHarnessConfig(
  binding: IAiCliBinding & { readonly codingTools: readonly string[] },
  options: Readonly<Record<string, unknown>>,
  plugin: IHarnessPluginOptions,
  extras: ICliHarnessExtras = {},
): CliHarnessOptions {
  const own: Record<string, unknown> = {};
  if (options.coding) {
    own.tools = binding.codingTools;
    own.allowed = binding.codingTools;
  }
  const sessionId = pick(options, "sessionId", "session_id");
  if (sessionId) {
    own.sessionId = sessionId;
  }
  if (options.resume) {
    own.resume = options.resume;
    const resumeCwd = pick(options, "resumeCwd", "resume_cwd");
    if (resumeCwd) {
      own.resumeCwd = resumeCwd;
    }
  }
  const state = nativeHarnessStateDir(options, plugin, binding.name);
  if (typeof options.replayHistory === "boolean") own.replayHistory = options.replayHistory;
  if (options.replayFromMessageId === null || typeof options.replayFromMessageId === "string") own.replayFromMessageId = options.replayFromMessageId;
  const model = (options.model as string | null | undefined) ?? null;
  if (model === null && plugin.allowAmbientLogin !== true && extras.ambientWhenNamed !== true) {
    throw new HarnessRouteError(
      binding.name,
      `the harness "${binding.name}" was not told which model to run on, so it would use its own (ambient) login: give the session a model, or set allowAmbientLogin: true on its plugin row`,
    );
  }
  const given = (options.options ?? {}) as Readonly<Record<string, unknown>>;
  return {
    cwd: String(options.cwd ?? "."),
    model,
    env: (options.env as Readonly<Record<string, string>> | null | undefined) ?? null,
    options: { ...own, ...given },
    stateDir: state ? String(state) : null,
    ...(plugin.command === undefined ? {} : { command: plugin.command }),
    preflight:
      model === null && extras.signedOut !== undefined
        ? async () => ((await extras.signedOut?.()) ? { code: AiErrorCode.CliSignedOut, message: SIGNED_OUT_MESSAGE(binding.name) } : null)
        : null,
  };
}
