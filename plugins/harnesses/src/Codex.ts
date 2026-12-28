import { CODEX_CAPABILITIES, CodexAppServerHarness, CodexBinding } from "@agent-harness/plugin-sdk";
import { cliHarnessConfig } from "./Cli";
import { codexSessionExists, withoutMissingResume } from "./NativeSession";
import { harnessPlugin } from "./Support";
import { codexRuntime, CodexModelRouteKind, nativeCodexModelId, type CodexModelRoute } from "@agent-harness/plugin-sdk";

export default harnessPlugin({
  name: new CodexBinding().name,
  description: "the codex CLI as the loop, over its app-server, with approvals held",
  capabilities: CODEX_CAPABILITIES,
  build: (options, plugin, requested) => {
    const binding = new CodexBinding();
    const model = requested.model ?? options.model;
    const route: CodexModelRoute = plugin.allowAmbientLogin === true
      ? { kind: CodexModelRouteKind.Account, modelId: nativeCodexModelId(model) }
      : { kind: CodexModelRouteKind.Gateway, address: typeof options.model === "string" ? options.model : null };
    const config = cliHarnessConfig(binding, { ...withoutMissingResume(options, (id) => codexSessionExists(id, codexRuntime().env)), model: route.kind === CodexModelRouteKind.Account ? null : route.address }, plugin);
    if (route.kind === CodexModelRouteKind.Gateway) return new CodexAppServerHarness(config, binding);
    const runtime = codexRuntime();
    return new CodexAppServerHarness({ ...config, command: plugin.command ?? runtime.command, env: runtime.env, options: { ...config.options, codexRoute: route } }, binding);
  },
});
