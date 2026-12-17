import { CliHarness } from "@agent-harness/agent/harness/cli/index";
import type { CliHarnessOptions, IAiCliBinding } from "@agent-harness/agent/harness/cli/index";
import { HarnessRouteError } from "@agent-harness/plugin-harnesses/Errors";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import type { IHarnessPluginOptions } from "./Support";

/** What a CLI harness needs beyond the plugin row's options. */
export interface ICliHarnessExtras {
  /**
   * The harness was picked by name (the router picks by id and never falls back), so a run with no model is on the person's own
   * login on purpose, not a silent change of account: no `allowAmbientLogin` needed. The agent's model, when it has one, is
   * still forwarded and still means a route.
   */
  readonly ambientWhenNamed?: boolean;
  /** True when the CLI's own login is signed out (the h1 probe's `signed_out`). Asked before an ambient turn; absent: not asked. */
  readonly signedOut?: () => Promise<boolean>;
}

/** The refusal of a turn on a signed-out login: it names the button that fixes it. */
export const SIGNED_OUT_MESSAGE = (name: string): string =>
  `${name} is signed out: open Settings > Harnesses and press Sign in, then run the turn again`;

function pick(options: Readonly<Record<string, unknown>>, camel: string, snake: string): unknown {
  return options[camel] ?? options[snake];
}

/**
 * A `CliHarness` from a turn's harness options, as `registerHarnesses` in `packages/harnesses/src/index.ts` builds one (the same
 * camelCase and snake_case spellings), plus the plugin's `command` for a CLI that is not on the path. `cwd` is read per turn (the host
 * gives the session's bound folder); `resume` is dropped when `resumeCwd`, where that CLI session started, is not that cwd.
 */
export function cliHarness(
  binding: IAiCliBinding & { readonly codingTools: readonly string[] },
  options: Readonly<Record<string, unknown>>,
  plugin: IHarnessPluginOptions,
  extras: ICliHarnessExtras = {},
): CliHarness {
  return new CliHarness(binding, cliHarnessConfig(binding, options, plugin, extras));
}

/** The `CliHarness` configuration `cliHarness` builds from (also read by the Codex app-server harness, a `CliHarness` too). */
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
  const state = pick(options, "stateDir", "state_dir");
  const model = (options.model as string | null | undefined) ?? null;
  if (model === null && plugin.allowAmbientLogin !== true && extras.ambientWhenNamed !== true) {
    // never a silent run on the CLI's own account: the agent's model, or an explicit row option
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
