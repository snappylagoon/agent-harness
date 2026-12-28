import { AGENT_LIST, AGENT_START, APPLY_CHECKPOINTS, AiToolSchema, MCP_LOADING, McpErrorCode, REDACTED, SCRIPT_TOOL_NAMES, SCRIPT_TOOL_PREFIX, scrubMcpEnvValue, scrubMcpHeaders, scrubText, scrubUrl } from "@agent-harness/core";
import { AiAgent, AiAgentConfigSchema, createToolInputValidator, AiOwnTools, AiToolAccess, AiToolErrorKind, AiToolFailure, AiToolSpecSchema, AiToolUnion, HookEvent, HookKind, HostedTool, LocalRuntime, McpRuntime, SCRIPT_TOOL_TRUST, ScreenedRuntime, TOOL_NAME_SEPARATOR, aiToolError, aiToolListEverything, mcpHttp, mcpStdio, operationSettings } from "@agent-harness/agent";
import { defaultGraph } from "@agent-harness/agent/default/graphs/index";
import { KEEP_RECENT_BATCHES, KEEP_RECENT_TURNS, OVER_RATIO } from "@agent-harness/agent/default/Defaults";
import { Compact, GENERATE } from "@agent-harness/agent/default/nodes/index";
import { SKILLS_TOOL } from "@agent-harness/agent/tools/BuiltinNames";
import { aiToolCompleted, aiToolFailed, aiToolFailedWith, aiToolListLists, approvalFor } from "@agent-harness/agent/tools/Contract";
import { registerTurnTools } from "@agent-harness/kernel";
import { registryClient, resolveModel } from "@agent-harness/plugin-providers";
import { ToolCallFailed, registerRuntime, runtimeToolEntry } from "@agent-harness/plugin-tools";
import { run as runScript } from "@agent-harness/script-runner";
import type { AgentHostBindings, McpHostBindings, ScriptToolsHostBindings } from "@agent-harness/plugin-sdk";

/** Host identities and sibling callbacks, configured before library use. */
export const agentBindings = {
  AiAgent,
  AiAgentConfigSchema,
  createToolInputValidator,
  operationSettings,
  ScreenedRuntime,
  defaultGraph,
  KEEP_RECENT_BATCHES,
  KEEP_RECENT_TURNS,
  OVER_RATIO,
  Compact,
  GENERATE,
  AGENT_LIST,
  AGENT_START,
  APPLY_CHECKPOINTS,
  SKILLS_TOOL,
  AiToolUnion,
  AiToolSchema,
  AiToolAccess,
  AiToolErrorKind,
  AiToolSpecSchema,
  aiToolCompleted,
  aiToolFailed,
  aiToolFailedWith,
  aiToolListLists,
  approvalFor,
  registryClient,
  resolveModel,
  ToolCallFailed,
} satisfies AgentHostBindings;

/** Transport, policy and registration owners remain with the host. */
export const mcpBindings = {
  MCP_LOADING,
  REDACTED,
  scrubMcpEnvValue,
  scrubMcpHeaders,
  scrubText,
  scrubUrl,
  AiToolAccess,
  AiToolErrorKind,
  AiToolFailure,
  LocalRuntime,
  McpErrorCode,
  McpRuntime,
  TOOL_NAME_SEPARATOR,
  aiToolListEverything,
  mcpHttp,
  mcpStdio,
  registerRuntime,
  runtimeToolEntry,
} satisfies McpHostBindings;

/** The actual script runner and turn-tool registration, without fallback runtimes. */
export const scriptToolsBindings = {
  runScript,
  AiOwnTools,
  AiToolAccess,
  AiToolErrorKind,
  AiToolSpecSchema,
  AiToolUnion,
  HostedTool,
  aiToolError,
  SCRIPT_TOOL_PREFIX,
  SCRIPT_TOOL_TRUST,
  SCRIPT_TOOL_NAMES,
  HookEvent,
  HookKind,
  registerTurnTools,
} satisfies ScriptToolsHostBindings;
