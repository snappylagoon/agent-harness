import { AcpHarness, CliName, OPENCODE_DIALECT, cliRuntime } from "@agent-harness/plugin-sdk";
import { HarnessRouteError } from "./Errors";
import { harnessPlugin, nativeHarnessStateDir, type IHarnessPluginOptions } from "./Support";

export function openCodeHarness(
  options: Readonly<Record<string, unknown>>,
  plugin: IHarnessPluginOptions,
  requested: { readonly model?: unknown } = {},
): AcpHarness {
  if (plugin.allowAmbientLogin !== true || plugin.apiKeySecret !== undefined) {
    throw new HarnessRouteError(OPENCODE_DIALECT.harness, "OpenCode uses its existing profile: set allowAmbientLogin: true; apiKeySecret is unsupported");
  }
  const rawModel = requested.model !== undefined ? requested.model : options.model;
  if (rawModel !== undefined && (typeof rawModel !== "string" || rawModel === "" || rawModel.includes(":"))) {
    throw new HarnessRouteError(OPENCODE_DIALECT.harness, "OpenCode requires an exact native model id, such as opencode/deepseek-v4.1-flash-free");
  }
  const runtime = cliRuntime(CliName.OpenCode);
  return new AcpHarness({
    dialect: OPENCODE_DIALECT,
    cwd: String(options.cwd ?? "."),
    command: plugin.command ?? runtime.command,
    env: runtime.env,
    nativeModel: true,
    model: typeof rawModel === "string" ? rawModel : null,
    stateDir: nativeHarnessStateDir(options, plugin, OPENCODE_DIALECT.harness),
    options: {
      resume: options.resume,
      resumeCwd: options.resumeCwd ?? options.resume_cwd,
      replayHistory: options.replayHistory,
      replayFromMessageId: options.replayFromMessageId,
    },
  });
}

export default harnessPlugin({
  name: OPENCODE_DIALECT.harness,
  description: "OpenCode over ACP using the person's existing profile",
  capabilities: new AcpHarness({ dialect: OPENCODE_DIALECT, cwd: "." }).capabilities,
  build: (options, plugin, requested) => openCodeHarness(options, plugin, requested),
});
