import { HarnessId } from "@agent-harness/core/Harnesses";
import { descriptorOf } from "../availability/Descriptors";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import type { IAiCliBinding } from "@agent-harness/agent/Authoring";
import type { AiCliEvent } from "@agent-harness/agent/Authoring";
import type { AiHostPlan } from "@agent-harness/agent/Authoring";
import { AiPermissionMode, AiShellProfile, AiToolAccess, aiPermissionSettingsEffectiveMode, conversationPrompt, promptImages, type IAiHarnessServices, type AiAgentContext, type CliReplayLimits, type CliReplayRequest } from "@agent-harness/agent/Authoring";
import type { AiCliLaunch, AiCliRefusal, IAiCliModelEndpoint } from "@agent-harness/agent/Authoring";
import { BEDROCK_CONVERSE, OLLAMA, newId, type IAiGenerator, AiStopReason, AiUsageSchema } from "@agent-harness/core/Authoring";
import type { AiUsage } from "@agent-harness/core/Authoring";
import { AiReasoningSchema, AiTextSchema, AiToolUseSchema } from "@agent-harness/core/Authoring";
import type { AiContent } from "@agent-harness/core/Authoring";
import type { AiResolvedModel } from "@agent-harness/core/Authoring";
import { claudeCliRuntime } from "../claude/Runtime";
import { CommandsHookState, locateCommandsHook } from "../claude/CommandsHook";
import { startModelGateway } from "../model-gateway";
import { documentedHarnessModelLimits } from "../availability/KnownModelLimits";
import { AGHA_MCP_SERVER, mcpToolName, ownMcpTool } from "@agent-harness/core/Authoring";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { claudeSessionExists } from "../NativeSession";


export const NAME = "claude_code";

const NOISE_SYSTEM: ReadonlySet<string> = new Set(["hook_started", "hook_response", "thinking_tokens"]);
const RESULT_KINDS: Readonly<Record<string, string>> = {
  error_max_turns: "max_turns",
  error_max_budget_usd: "budget",
};
const STOP_REASONS: ReadonlySet<string> = new Set(Object.values(AiStopReason));

export const OLLAMA_URL = "http://localhost:11434";

/** Session identity modes for Claude's persisted or ephemeral invocations. */
export const ClaudeSessionMode = {
  Fresh: "fresh",
  Resume: "resume",
  Ephemeral: "ephemeral",
} as const;
export type ClaudeSessionMode = (typeof ClaudeSessionMode)[keyof typeof ClaudeSessionMode];

/** The observed way a CLI echoes a prompt's `uuid`; none is assumed before a recording proves it. */
export const ClaudePromptUuidEcho = {
  Result: "user_message_uuid",
  Results: "user_message_uuids",
  Replay: "replay_user_messages",
} as const;
export type ClaudePromptUuidEcho = (typeof ClaudePromptUuidEcho)[keyof typeof ClaudePromptUuidEcho];

export type ClaudeSessionIdentity =
  | { readonly mode: typeof ClaudeSessionMode.Fresh; readonly sessionId: string }
  | { readonly mode: typeof ClaudeSessionMode.Resume; readonly sessionId: string }
  | { readonly mode: typeof ClaudeSessionMode.Ephemeral };

export type ClaudeStreamInputEvidence = {
  /** Full CLI versions recorded with fixtures that proved newline-delimited stream-json input. */
  readonly versions: readonly string[];
  /** Session modes those recordings cover. Every other mode stays one-shot. */
  readonly sessions: readonly ClaudeSessionMode[];
  /** The prompt-UUID echo mechanism the recording proved. */
  readonly promptUuidEcho: ClaudePromptUuidEcho;
};

/**
 * Recorded Claude CLI evidence for stream-json stdin. Empty until real version-specific
 * fixtures prove prompt framing, session modes and reliable prompt-UUID correlation;
 * without an entry the binding keeps the one-shot string stdin path.
 */
export const CLAUDE_STREAM_INPUT_EVIDENCE: readonly ClaudeStreamInputEvidence[] = [];

/**
 * A trusted stream-input capability, injected by an owner that has resolved the exact
 * CLI version from a trusted source. User-facing options are never consulted for this.
 * Production passes nothing until the production evidence table is populated.
 */
export type ClaudeStreamInputTrust = {
  /** Exact resolved CLI version, matched literally against an evidence row's versions. */
  readonly version: string;
  /** Evidence rows to search; defaults to the empty production evidence table. */
  readonly evidence?: readonly ClaudeStreamInputEvidence[];
};

const CLAUDE_SESSION_MODES: ReadonlySet<string> = new Set(Object.values(ClaudeSessionMode));
const CLAUDE_ECHO_MODES: ReadonlySet<string> = new Set(Object.values(ClaudePromptUuidEcho));
const CLAUDE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isClaudeUuid(value: string): boolean {
  return CLAUDE_UUID.test(value);
}

/** The session identity an invocation selects, or null when a persisted identity is missing or invalid. */
export function claudeSessionIdentity(options: Readonly<Record<string, unknown>>): ClaudeSessionIdentity | null {
  if (!options.persist) {
    return { mode: ClaudeSessionMode.Ephemeral };
  }
  const resume = options.resume;
  if (resume !== undefined && resume !== null && resume !== "") {
    return typeof resume === "string" && isClaudeUuid(resume)
      ? { mode: ClaudeSessionMode.Resume, sessionId: resume }
      : null;
  }
  const id = options.sessionId ?? options.session_id;
  return typeof id === "string" && isClaudeUuid(id)
    ? { mode: ClaudeSessionMode.Fresh, sessionId: id }
    : null;
}

function claudeSessionArgs(identity: ClaudeSessionIdentity): string[] {
  if (identity.mode === ClaudeSessionMode.Fresh) {
    return ["--session-id", identity.sessionId];
  }
  if (identity.mode === ClaudeSessionMode.Resume) {
    return ["--resume", identity.sessionId];
  }
  return ["--no-session-persistence"];
}

function usableEvidenceRow(row: ClaudeStreamInputEvidence): boolean {
  if (row.versions.length === 0 || row.sessions.length === 0) {
    return false;
  }
  if (!CLAUDE_ECHO_MODES.has(row.promptUuidEcho)) {
    return false;
  }
  return row.sessions.every((mode) => CLAUDE_SESSION_MODES.has(mode));
}

/**
 * The evidence row matching both the trusted exact CLI version and the current session
 * mode in the same row, or null when either is absent, mismatched or unverified.
 */
export function claudeStreamInputEvidence(
  version: string | null | undefined,
  mode: ClaudeSessionMode,
  evidence: readonly ClaudeStreamInputEvidence[] = CLAUDE_STREAM_INPUT_EVIDENCE,
): ClaudeStreamInputEvidence | null {
  if (typeof version !== "string" || version === "" || !CLAUDE_SESSION_MODES.has(mode)) {
    return null;
  }
  for (const row of evidence) {
    if (!usableEvidenceRow(row)) {
      continue;
    }
    if (!row.versions.includes(version) || !row.sessions.includes(mode)) {
      continue;
    }
    return row;
  }
  return null;
}

export type ClaudeStreamUserFrame = {
  readonly type: "user";
  readonly uuid: string;
  readonly message: {
    readonly role: "user";
    readonly content: readonly (
      | { readonly type: "text"; readonly text: string }
      | { readonly type: "image"; readonly source: { type: "base64"; media_type: string; data: string } }
    )[];
  };
  readonly parent_tool_use_id: null;
  readonly session_id?: string;
};

/**
 * One newline-delimited Claude stream-json user frame for the initial prompt.
 * Persisted frames carry the same session id as `--session-id`/`--resume` (as
 * Orca dispatches); ephemeral frames omit it (as T3's direct CLI input does).
 * The fresh prompt uuid follows the correlation field both references use.
 */
export function claudeUserMessageFrame(
  prompt: string,
  identity: ClaudeSessionIdentity,
  uuid: string = newId(),
  images: ReturnType<typeof promptImages> = [],
): ClaudeStreamUserFrame {
  const frame = {
    type: "user" as const,
    uuid,
    message: { role: "user" as const, content: [{ type: "text" as const, text: prompt }, ...images.map(({ mimeType, data }) => ({
      type: "image" as const, source: { type: "base64" as const, media_type: mimeType, data },
    }))] },
    parent_tool_use_id: null,
  };
  return identity.mode === ClaudeSessionMode.Ephemeral ? frame : { ...frame, session_id: identity.sessionId };
}

type Row = Record<string, unknown>;

function isRow(value: unknown): value is Row {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function rowOf(value: unknown): Row {
  return isRow(value) ? value : {};
}

function text(value: unknown): string {
  return value === undefined || value === null || value === false || value === 0 ? "" : String(value);
}

function anthropic(wire: string): boolean {
  return wire.includes("claude") || wire.includes("anthropic");
}

function quoted(path: string): string {
  return `"${path.replaceAll("\\", "/").replaceAll('"', "")}"`;
}

function commandRulesSettings(plan: AiHostPlan, hookPath: string): string {
  const rules = join(plan.directory, "command-rules.json");
  writeFileSync(rules, JSON.stringify([...plan.commandRules]), "utf-8");
  const hook = `${quoted(process.execPath)} --no-env-file ${quoted(hookPath)} ${quoted(rules)}`;
  const settings = join(plan.directory, "command-rules-settings.json");
  writeFileSync(
    settings,
    JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: hook }] }] } }),
    "utf-8",
  );
  return settings;
}

class ModelEndpoint implements IAiCliModelEndpoint {
  constructor(
    readonly env: Readonly<Record<string, string>>,
    private readonly served: { stop(): Promise<void> },
  ) {}

  async stop(): Promise<void> {
    await this.served.stop();
  }
}

export function claudePermissionMode(mode: AiPermissionMode, readOnly = false): string {
  if (readOnly) return "default";
  if (mode === AiPermissionMode.Bypass || mode === AiPermissionMode.Autonomous) return "bypassPermissions";
  if (mode === AiPermissionMode.Auto) return "acceptEdits";
  return "default";
}

export class ClaudeCodeBinding implements IAiCliBinding {
  readonly imageInput = "native" as const;
  readonly name = NAME;
  readonly executable = "claude";
  readonly runtime = () => claudeCliRuntime();
  readonly minimumVersion = descriptorOf(HarnessId.ClaudeCode).minimumVersion;
  readonly callIdKey = "claudecode/toolUseId";
  readonly codingTools: readonly string[] = ["Bash", "Read", "Edit", "Write", "Glob", "Grep", "NotebookEdit", "TodoWrite", "Skill"];
  readonly versionArgv = null;
  readonly versionEnv: Readonly<Record<string, string>> = {};
  readonly server: string;

  private readonly streamInputTrust: ClaudeStreamInputTrust | null;

  constructor(server: string = AGHA_MCP_SERVER, streamInputTrust: ClaudeStreamInputTrust | null = null) {
    this.server = server;
    this.streamInputTrust = streamInputTrust;
  }

  cliTool(tool: string): string {
    return mcpToolName(this.server, tool);
  }

  plain(tool: string): string {
    return ownMcpTool(this.server, tool) ?? tool;
  }

  private streamInput(options: Readonly<Record<string, unknown>>): { readonly identity: ClaudeSessionIdentity; readonly replay: boolean } | null {
    const trust = this.streamInputTrust;
    if (trust === null) {
      return null;
    }
    const identity = claudeSessionIdentity(options);
    if (identity === null) {
      return null;
    }
    const evidence = claudeStreamInputEvidence(trust.version, identity.mode, trust.evidence ?? CLAUDE_STREAM_INPUT_EVIDENCE);
    if (evidence === null) {
      return null;
    }
    return { identity, replay: evidence.promptUuidEcho === ClaudePromptUuidEcho.Replay };
  }

  prepareSession(options: Record<string, unknown>, env: Record<string, string>, _stateDir: string | null, cwd: string): void {
    if (env.CLAUDE_CONFIG_DIR) env.CLAUDE_CONFIG_DIR = resolve(cwd, env.CLAUDE_CONFIG_DIR);
    if (typeof options.resume === "string" && !claudeSessionExists(options.resume, env)) {
      delete options.resume;
      options.replayHistory = true;
      options.replayFromMessageId = null;
      options.resumeNote = "The native Claude Code session is missing; a new session was started with local history";
    }
  }

  argv(context: AiAgentContext, step: IAiHarnessServices, options: Readonly<Record<string, unknown>>): string[] {
    const tools = Array.isArray(options.tools) ? options.tools.map(String) : [];
    const mode = step.permissions ? aiPermissionSettingsEffectiveMode(step.permissions) : AiPermissionMode.Manual;
    const readOnly = step.toolAccess === AiToolAccess.Read || step.permissions?.shellProfile === AiShellProfile.ReadOnly;
    const streaming = this.streamInput(options);
    const live = options.liveInput === true;
    const argv = [
      "-p",
      ...(!live && streaming === null && !context.turn.messages?.[0]?.content.some(part => part.kind === "file" && part.source.kind === "bytes" && part.mediaType.startsWith("image/"))
        ? []
        : ["--input-format", "stream-json", ...(live || streaming?.replay ? ["--replay-user-messages"] : [])]),
      "--output-format",
      "stream-json",
      "--verbose",
      "--include-partial-messages",
      ...(streaming !== null
        ? claudeSessionArgs(streaming.identity)
        : options.persist
          ? session(options)
          : ["--no-session-persistence"]),
      "--strict-mcp-config",
      "--permission-mode",
      claudePermissionMode(mode, readOnly),
      "--setting-sources",
      "user",
      "--tools",
      tools.join(","),
    ];
    const turns = options.maxTurns !== undefined ? options.maxTurns : context.budget.maxSteps;
    if (turns !== null && turns !== undefined) {
      argv.push("--max-turns", String(turns));
    }
    const limit = context.budget.maxCostUsd;
    if (limit !== null && limit !== undefined) {
      const spent = Number(context.turn.spend.costUsd ?? 0);
      const left = Math.max(0, Number(limit) - spent);
      argv.push("--max-budget-usd", left.toFixed(2));
    }
    if (options.model !== undefined && options.model !== null) {
      argv.push("--model", String(options.model));
    }
    if (typeof options.effort === "string") {
      argv.push("--effort", options.effort);
    }
    return argv;
  }

  route(resolved: AiResolvedModel, scratch: string): AiCliLaunch | AiCliRefusal {
    const provider = resolved.provider;
    const wire = resolved.model.id;
    const connection = provider.connection;
    const env: Record<string, string> = {
      CLAUDE_CONFIG_DIR: join(scratch, "claude"),
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    };
    let modelEndpoint = false;
    let where: string;
    if (provider.protocol === BEDROCK_CONVERSE && !anthropic(wire)) {
      modelEndpoint = true;
      where = `${provider.id} (${text(connection.region) || "?"}) through the model gateway`;
    } else if (provider.protocol === BEDROCK_CONVERSE) {
      if (!connection.region) {
        return { code: AiErrorCode.CliRouteUnsupported, message: `provider '${provider.id}' has no region` };
      }
      env.CLAUDE_CODE_USE_BEDROCK = "1";
      env.AWS_REGION = String(connection.region);
      if (connection.profile) {
        env.AWS_PROFILE = String(connection.profile);
      }
      where = `${provider.id} (${String(connection.region)})`;
    } else if (provider.protocol === OLLAMA) {
      const base = (text(connection.base_url) || OLLAMA_URL).replace(/\/+$/, "");
      env.ANTHROPIC_BASE_URL = base;
      env.ANTHROPIC_AUTH_TOKEN = "ollama";
      env.ANTHROPIC_API_KEY = "";
      where = `${provider.id} (${base})`;
    } else {
      return {
        code: AiErrorCode.CliRouteUnsupported,
        message: `${this.name} has no route to a '${provider.protocol}' provider; it has: ${BEDROCK_CONVERSE}, ${OLLAMA}`,
      };
    }
    env.ANTHROPIC_MODEL = wire;
    env.ANTHROPIC_SMALL_FAST_MODEL = wire;
    for (const slot of ["OPUS", "SONNET", "HAIKU"]) {
      env[`ANTHROPIC_DEFAULT_${slot}_MODEL`] = wire;
    }
    return { env, argv: ["--model", wire], files: {}, description: `${where} ${wire}`, modelEndpoint };
  }

  async startModelEndpoint(generator: IAiGenerator, address: string): Promise<IAiCliModelEndpoint> {
    const served = await startModelGateway(generator, address);
    const env = { ANTHROPIC_BASE_URL: served.url, ANTHROPIC_AUTH_TOKEN: served.token, ANTHROPIC_API_KEY: "" };
    return new ModelEndpoint(env, served);
  }

  hostArgv(plan: AiHostPlan): string[] {
    const argv = ["--mcp-config", plan.config];
    if (plan.approvalTool !== null) {
      argv.push("--permission-prompt-tool", plan.approvalTool);
    }
    if (plan.allowed.length > 0) {
      argv.push("--allowedTools", plan.allowed.join(","));
    }
    if (plan.commandRules.length > 0) {
      // The hook is shipped beside a script bundle. Where it cannot run (a compiled executable) the rules cannot be checked, so the shell goes.
      const hook = locateCommandsHook();
      argv.push(...(hook.state === CommandsHookState.Ready ? ["--settings", commandRulesSettings(plan, hook.path)] : ["--disallowedTools", "Bash"]));
    }
    return argv;
  }

  replayRequest(_context: AiAgentContext, limits?: CliReplayLimits, options?: Readonly<Record<string, unknown>>): CliReplayRequest | null {
    // A resumed CLI session already holds the earlier conversation.
    if (typeof options?.resume === "string" && options.resume !== "" && options.replayHistory !== true) return null;
    const model = typeof options?.model === "string" ? options.model : null;
    return {
      limits: limits ?? (model === null ? undefined : documentedHarnessModelLimits(model)),
      replayFromMessageId: typeof options?.replayFromMessageId === "string" ? options.replayFromMessageId : null,
      ...(options?.replayHistory === true ? { force: true } : {}),
    };
  }

  prompt(context: AiAgentContext, limits?: CliReplayLimits, options?: Readonly<Record<string, unknown>>): string {
    const replay = this.replayRequest(context, limits, options);
    const replayHistory = typeof options?.replayHistory === "boolean" ? options.replayHistory : replay !== null;
    const text = conversationPrompt(context, replay?.limits, {
      replayHistory,
      replayFromMessageId: typeof options?.replayFromMessageId === "string" ? options.replayFromMessageId : replay?.replayFromMessageId ?? null,
    });
    const images = promptImages(context);
    if (!images.length || options?.liveInput === true || this.streamInput(options ?? {}) !== null) return text;
    // One user frame followed by EOF. This does not enable live steering.
    const identity = claudeSessionIdentity(options ?? {}) ?? { mode: ClaudeSessionMode.Ephemeral };
    return JSON.stringify(claudeUserMessageFrame(text, identity, undefined, images)) + "\n";
  }

  inputFrames(
    context: AiAgentContext,
    _step: IAiHarnessServices,
    prompt: string,
    options: Readonly<Record<string, unknown>>,
  ): readonly string[] | null {
    if (options.liveInput === true) {
      return [JSON.stringify(claudeUserMessageFrame(prompt, { mode: ClaudeSessionMode.Ephemeral }, undefined, promptImages(context)))];
    }
    const streaming = this.streamInput(options);
    return streaming === null ? null : [JSON.stringify(claudeUserMessageFrame(prompt, streaming.identity, undefined, promptImages(context)))];
  }

  hostEnv(_plan: AiHostPlan): Record<string, string> {
    return {};
  }

  parse(line: string): AiCliEvent[] {
    let row: unknown;
    try {
      row = JSON.parse(line);
    } catch {
      return [{ type: "unrecognised", line, why: "not JSON" }];
    }
    if (!isRow(row) || typeof row.type !== "string") {
      return [{ type: "unrecognised", line, why: "no type" }];
    }
    switch (row.type) {
      case "system":
        return this.system(row, line);
      case "stream_event":
        return this.streamEvent(row, line);
      case "assistant":
        return this.assistant(row, line);
      case "user":
        return this.user(row);
      case "result":
        return this.result(row);
      case "rate_limit_event":
      case "command_lifecycle":
        return [];
      default:
        return [{ type: "unrecognised", line, why: `unknown type '${row.type}'` }];
    }
  }


  private system(row: Row, line: string): AiCliEvent[] {
    const subtype = row.subtype;
    if (row.parent_tool_use_id) return [];
    if (subtype === "model_refusal_fallback" && row.scope !== "local" && typeof row.fallback_model === "string") {
      return [{ type: "runtime", update: { kind: "settings", model: row.fallback_model } }];
    }
    if (subtype === "compact_boundary") {
      const { pre_tokens: before, post_tokens: after } = rowOf(row.compact_metadata);
      return [{ type: "runtime", update: {
        kind: "compacted",
        before: typeof before === "number" && Number.isSafeInteger(before) && before >= 0 ? before : null,
        ...(typeof after === "number" && Number.isSafeInteger(after) && after >= 0 ? { after } : {}),
      } }];
    }
    if (subtype === "status") {
      // Claude Code also sends other statuses here; only compaction concerns the context.
      if (row.compact_result === "failed") return [{ type: "runtime", update: { kind: "compaction_failed" } }];
      return row.status === "compacting" ? [{ type: "runtime", update: { kind: "compacting" } }] : [];
    }
    if (subtype === "init") {
      return [
        {
          type: "init",
          sessionId: text(row.session_id),
          model: typeof row.model === "string" ? row.model : null,
          version: typeof row.claude_code_version === "string" ? row.claude_code_version : null,
          permissionMode: typeof row.permissionMode === "string" ? row.permissionMode : null,
        },
        ...claudeRuntime(row).map((event) => (event.type === "runtime" && event.update.kind === "settings" ? { ...event, update: { ...event.update, resolved: true } } : event)),
      ];
    }
    if (typeof subtype === "string" && NOISE_SYSTEM.has(subtype)) {
      return [];
    }
    return [{ type: "unrecognised", line, why: `unknown system subtype '${text(subtype)}'` }];
  }

  private streamEvent(row: Row, line: string): AiCliEvent[] {
    const event = rowOf(row.event);
    switch (event.type) {
      case "message_start": {
        const message = rowOf(event.message);
        return [
          {
            type: "message_start",
            messageId: text(message.id),
            model: typeof message.model === "string" ? message.model : null,
          },
        ];
      }
      case "content_block_delta": {
        const delta = rowOf(event.delta);
        if (delta.type === "text_delta") {
          const index = event.index;
          return [{ type: "text_delta", text: text(delta.text), ...(typeof index === "number" && Number.isSafeInteger(index) && index >= 0 ? { index } : {}) }];
        }
        if (delta.type === "thinking_delta") {
          return [{ type: "reasoning_delta", text: text(delta.thinking) }];
        }
        return [];
      }
      case "message_delta":
        return [
          {
            type: "message_end",
            stopReason: stopReason(rowOf(event.delta).stop_reason),
            usage: usageOf(event.usage),
          },
        ];
      case "message_stop":
        return [{ type: "message_stop" }];
      case "content_block_start": {
        const block = rowOf(event.content_block);
        if (block.type === "tool_use") {
          return [{ type: "tool_use_start", toolUseId: text(block.id), name: this.plain(text(block.name)) }];
        }
        return [];
      }
      case "content_block_stop":
        return [];
      default:
        return [{ type: "unrecognised", line, why: `unknown stream event '${text(event.type)}'` }];
    }
  }

  private assistant(row: Row, line: string): AiCliEvent[] {
    const message = rowOf(row.message);
    const blocks = Array.isArray(message.content) ? message.content : [];
    if (row.error || row.is_api_error_message) {
      const said = blocks
        .filter((block) => isRow(block) && block.type === "text")
        .map((block) => text((block as Row).text))
        .join(" ");
      return [{ type: "api_error", message: said || text(row.error) }];
    }
    const events: AiCliEvent[] = [];
    if (!row.parent_tool_use_id) events.push(...claudeRuntime(message));
    for (const raw of blocks) {
      const block = rowOf(raw);
      let part: AiContent | null;
      try {
        part = this.part(block);
      } catch (error) {
        events.push({ type: "unrecognised", line, why: `unreadable block '${text(block.type)}': ${(error as Error).message}` });
        continue;
      }
      if (part === null) {
        if (block.type !== "thinking" && block.type !== "redacted_thinking") {
          events.push({ type: "unrecognised", line, why: `unknown block '${text(block.type)}'` });
        }
        continue;
      }
      events.push({
        type: "block",
        messageId: text(message.id),
        part,
        model: typeof message.model === "string" ? message.model : null,
        usage: usageOf(message.usage),
      });
    }
    return events;
  }

  private part(block: Row): AiContent | null {
    switch (block.type) {
      case "text":
        return AiTextSchema.parse({ text: text(block.text) });
      case "thinking": {
        const thinking = text(block.thinking);
        const signature = typeof block.signature === "string" && block.signature ? block.signature : null;
        return thinking || signature ? AiReasoningSchema.parse({ text: thinking, signature }) : null;
      }
      case "tool_use":
        return AiToolUseSchema.parse({ toolUseId: String(block.id), name: this.plain(String(block.name)), input: rowOf(block.input) });
      default:
        return null;
    }
  }

  private user(row: Row): AiCliEvent[] {
    const content = rowOf(row.message).content;
    if (!Array.isArray(content)) {
      return [];
    }
    return content
      .filter((block): block is Row => isRow(block) && block.type === "tool_result")
      .map(
        (block): AiCliEvent => ({
          type: "tool_result",
          toolUseId: text(block.tool_use_id),
          output: resultText(block.content),
          isError: Boolean(block.is_error),
        }),
      );
  }

  private result(row: Row): AiCliEvent[] {
    const subtype = text(row.subtype);
    let kind: string;
    if (row.is_error) {
      kind = text(row.terminal_reason) || subtype || "error";
    } else {
      kind = RESULT_KINDS[subtype] ?? (text(row.terminal_reason) || "completed");
    }
    const denials = Array.isArray(row.permission_denials) ? row.permission_denials : [];
    const windows: AiCliEvent[] = [];
    for (const [model, value] of Object.entries(rowOf(row.modelUsage))) {
      const window = rowOf(value).contextWindow;
      if (typeof window === "number" && Number.isSafeInteger(window) && window > 0) {
        windows.push({ type: "runtime", update: { kind: "window", model, window } });
      }
    }
    return [
      ...windows,
      {
        type: "result",
        isError: Boolean(row.is_error) || subtype in RESULT_KINDS,
        kind,
        text: text(row.result),
        turns: typeof row.num_turns === "number" ? row.num_turns : null,
        costUsd: typeof row.total_cost_usd === "number" ? row.total_cost_usd : null,
        permissionDenials: denials.map((denial) => text(rowOf(denial).tool_name)),
        models: Object.keys(rowOf(row.modelUsage)),
        sessionId: row.session_id ? String(row.session_id) : null,
      },
    ];
  }
}


function session(options: Readonly<Record<string, unknown>>): string[] {
  if (options.resume) {
    return ["--resume", String(options.resume)];
  }
  const id = options.sessionId ?? options.session_id;
  if (id) {
    return ["--session-id", String(id)];
  }
  return [];
}

function claudeRuntime(message: Row): AiCliEvent[] {
  const events: AiCliEvent[] = [];
  const model = text(message.model);
  if (model === "<synthetic>") return [];
  const settings = rowOf(message.settings);
  const applied = rowOf(settings.applied);
  const effort = applied.effort === null ? null : text(applied.effort) || text(rowOf(settings.effective).effortLevel) ||
    text(message.effort) || text(message.reasoning_effort);
  if (model || effort !== "") events.push({ type: "runtime", update: {
    kind: "settings", ...(model ? { model } : {}), ...(effort !== "" ? { reasoning: effort } : {}),
  } });
  const usage = usageOf(message.usage);
  if (usage) {
    const used = usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens + usage.outputTokens;
    if (used > 0) events.push({ type: "runtime", update: { kind: "usage", used, window: null } });
  }
  return events;
}

function usageOf(raw: unknown): AiUsage | null {
  if (!isRow(raw)) {
    return null;
  }
  return AiUsageSchema.parse({
    inputTokens: Number(raw.input_tokens ?? 0) || 0,
    outputTokens: Number(raw.output_tokens ?? 0) || 0,
    cacheReadTokens: Number(raw.cache_read_input_tokens ?? 0) || 0,
    cacheWriteTokens: Number(raw.cache_creation_input_tokens ?? 0) || 0,
  });
}

function stopReason(raw: unknown): AiStopReason | null {
  if (raw === "model_context_window_exceeded") {
    return AiStopReason.ContextWindow;
  }
  return typeof raw === "string" && STOP_REASONS.has(raw) ? (raw as AiStopReason) : null;
}

function resultText(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .filter((block): block is Row => isRow(block) && block.type === "text")
      .map((block) => text(block.text))
      .join("\n");
  }
  return "";
}
