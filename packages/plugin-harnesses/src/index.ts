/**
 * Harness plugins: one per harness, each registering into `harnesses` with its capabilities and a factory that builds the real
 * harness, and a router that picks one by id.
 *
 * - `AgentHarness.ts`: `agent-harness`, our own loop (builds `null`: the agent's own graph)
 * - `ClaudeCode.ts`: `claude_code`; `Pi.ts`: `pi`; `Codex.ts`: `codex`: a `CliHarness` over the binding, options as `registerHarnesses`
 * - `Grok.ts`: `grok`: an `AcpHarness` over `grok agent stdio` (ACP), on the person's own login or an `apiKeySecret`
 * - `Antigravity.ts`: `antigravity`: an `AcpHarness` over `agy acp` (ACP), on the person's own Google sign-in
 * - `Router.ts`: `harness-router`, the `harnessRouter` service: `route(id)`, `harnessFor(id, options)`, `legacyRegistry()`
 * - `Support.ts`: `harnessPlugin`, the lease that stops what a plugin built when it goes away, the lifecycle events
 */

export { default as antigravity } from "./Antigravity";
export { default as agentHarness } from "./AgentHarness";
export { default as claudeCode } from "./ClaudeCode";
export { default as codex } from "./Codex";
export { default as grok } from "./Grok";
export { default as pi } from "./Pi";
export { default as harnessRouter, HarnessRouter, HarnessRouteError } from "./Router";
export type { IRoutedHarness } from "./Router";
export { HarnessLeases, capabilitiesData, harnessPlugin } from "./Support";
export type { IHarnessLifecycle, IHarnessPluginOptions, IHarnessSpec } from "./Support";
