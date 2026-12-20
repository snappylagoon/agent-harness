import { AcpHarness, ANTIGRAVITY_DIALECT, antigravityDialect, antigravityRuntime } from "@agent-harness/harnesses";
import type { AcpHarnessOptions } from "@agent-harness/harnesses";
import { HarnessRouteError } from "@agent-harness/plugin-harnesses/Errors";
import { harnessPlugin } from "./Support";
import type { IHarnessPluginOptions } from "./Support";

export function antigravityHarness(
  options: Readonly<Record<string, unknown>>,
  plugin: IHarnessPluginOptions,
  requested: { readonly model?: unknown } = {},
): AcpHarness {
  if (plugin.allowAmbientLogin !== true) {
    throw new HarnessRouteError(
      ANTIGRAVITY_DIALECT.harness,
      `the harness "${ANTIGRAVITY_DIALECT.harness}" uses the agy CLI's own Google sign-in and has no API-key route: set allowAmbientLogin: true on its plugin row`,
    );
  }
  const runtime = antigravityRuntime();
  const rawModel = requested.model ?? options.model;
  const model = typeof rawModel === "string" && rawModel !== "" && !rawModel.includes(":") ? rawModel : null;
  const config: AcpHarnessOptions = {
    dialect: antigravityDialect(plugin.geminiDir),
    cwd: String(options.cwd ?? "."),
    command: plugin.command ?? runtime.command,
    env: runtime.env,
    model,
    nativeModel: true,
    ...(options.resume ? { options: { resume: options.resume } } : {}),
  };
  return new AcpHarness(config);
}

export default harnessPlugin({
  name: ANTIGRAVITY_DIALECT.harness,
  description: "the Antigravity CLI (agy) as the loop, over ACP, on the person's own Google sign-in",
  capabilities: new AcpHarness({ dialect: ANTIGRAVITY_DIALECT, cwd: "." }).capabilities,
  build: (options, plugin, requested) => antigravityHarness(options, plugin, requested),
});
