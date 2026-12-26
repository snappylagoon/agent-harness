import {
  AGHA_MCP_SERVER,
  AiCallErrorKind,
  AiErrorCode,
  AiResolvedTextSettingsSchema,
  HarnessId,
  aiCallError,
  aiReasoningEffortToStandard,
} from "@agent-harness/core";
import { adaptReasoningEffort } from "@agent-harness/core/ModelSelection";
import {
  AiCliHost,
  AiTurnOutcome,
  steerPrompt,
  AiPermissionMode,
  AiShellProfile,
  AiToolAccess,
  aiPermissionSettingsEffectiveMode,
  classifyCommand,
  commandLinesOf,
  failedEnd,
  aiHarnessCapabilities,
  AiSignalHarness,
  type IAiCliNaming,
  type IAiHarnessServices,
  type AiSteer,
  type AiHarnessEnd,
  type AiHarnessSignal,
  type AiAgentContext,
  conversationPromptResolved,
  continuedConversationPromptResolved,
} from "@agent-harness/agent";
import {
  AcpSessionUpdateKind,
  AcpToolKind,
  type AcpMcpServer,
  type AcpRequestPermissionParams,
  type AcpRequestPermissionResult,
  type AcpSessionUpdate,
} from "@agent-harness/acp";
import { acpChildEnv } from "./AcpProcess";
import { AcpClient, AcpStartError, type AcpClientHandlers, type AcpClientOptions, type AcpPromptOutcome } from "./AcpClient";
import {
  ACP_TOOL_NAMES,
  type AcpHostedCall,
  AcpTurnSignals,
  endOfStopReason,
  failedAcpEnd,
  PERMISSION_CANCELLED,
  permissionOutcome,
  toolInputOf,
  readAcpHostedCall,
  toolNameOfKind,
} from "./AcpSignals";
import { canCancel } from "./AcpSession";
import type { AcpDialect } from "./Dialect";
import { documentedHarnessModelLimits } from "../availability/KnownModelLimits";

export type AcpHarnessOptions = {
  readonly dialect: AcpDialect;
  readonly cwd: string;
  readonly command?: readonly string[] | null;
  readonly env?: Readonly<Record<string, string>> | null;
  readonly apiKey?: string | null;
  readonly processEnv?: Readonly<Record<string, string | undefined>>;
  readonly options?: Readonly<Record<string, unknown>> | null;
  readonly cancelTimeoutMs?: number;
  readonly model?: string | null;
  readonly nativeModel?: boolean;
  readonly clientFactory?: (options: AcpClientOptions) => AcpClient;
};

type Item =
  | { readonly type: "update"; readonly update: AcpSessionUpdate }
  | { readonly type: "outcome"; readonly outcome: AcpPromptOutcome }
  | { readonly type: "lost"; readonly reason: string };

const ACP_NAMING: IAiCliNaming = {
  server: AGHA_MCP_SERVER,
  callIdKey: "acp/toolCallId",
  cliTool: (tool: string): string => tool,
  plain: (tool: string): string => tool,
};

function isItem(value: unknown): value is Item {
  return typeof value === "object" && value !== null && "type" in value;
}

export interface AntigravityPermissions {
  readonly modeId: "default" | "auto";
  readonly skipPermissions: boolean;
}

export function antigravityPermissionsFor(
  mode: AiPermissionMode,
  readOnly = false,
): AntigravityPermissions {
  if (readOnly) {
    return { modeId: "default", skipPermissions: false };
  }
  if (mode === AiPermissionMode.Bypass || mode === AiPermissionMode.Autonomous) {
    return { modeId: "auto", skipPermissions: true };
  }
  if (mode === AiPermissionMode.Auto) {
    return { modeId: "auto", skipPermissions: false };
  }
  return { modeId: "default", skipPermissions: false };
}

export class AcpHarness extends AiSignalHarness {
  override capabilities = aiHarnessCapabilities({
    approvals: "hold",
    needs: new Set(["cli", "filesystem"]),
  });

  resumeNote: string | null = null;

  sessionId: string | null = null;

  private host: AiCliHost | null = null;
  private client: AcpClient | null = null;
  private turnId = "";
  private selectedModel: string | null = null;
  private selectedThoughtLevel: string | null = null;

  constructor(private readonly config: AcpHarnessOptions) {
    super();
    this.name = config.dialect.harness;
    this.selectedModel = config.model ?? null;
  }

  async textSettings(model: string, values: Readonly<Record<string, unknown>>) {
    if (this.config.nativeModel !== true) return null;
    const chosen = typeof model === "string" && model !== "" && !model.includes(":") ? model : this.config.model ?? null;
    this.selectedModel = chosen;
    this.selectedThoughtLevel = null;
    const result = AiResolvedTextSettingsSchema.safeParse({ modelId: chosen ?? model, maxOutputTokens: 8192, ...values });
    if (!result.success) {
      return aiCallError({ kind: AiCallErrorKind.Request, code: AiErrorCode.InvalidRequest, message: `Invalid ${this.config.dialect.displayName} turn settings`, retryable: false });
    }
    if (result.data.reasoning !== undefined) {
      const effort = adaptReasoningEffort(result.data.reasoning, { supportedEfforts: ["low", "medium", "high", "xhigh"] });
      if (effort !== undefined) {
        const standard = aiReasoningEffortToStandard(effort);
        this.selectedThoughtLevel = standard === "max" ? "xhigh" : standard;
      }
    }
    return result.data;
  }

  override stop(): void {
    const client = this.client;
    if (client === null) return;
    if (canCancel(client.state)) client.cancel(this.turnId);
    else void client.close("stopped");
  }

  override held(): number {
    return this.host !== null ? this.host.held() : 0;
  }

  override async *signals(
    context: AiAgentContext,
    step: IAiHarnessServices,
  ): AsyncGenerator<AiHarnessSignal, void, undefined> {
    const { dialect } = this.config;
    const host = new AiCliHost(ACP_NAMING, step, ACP_TOOL_NAMES, { context });
    this.host = host;
    const risky = host.refusal();
    if (risky.length > 0) {
      yield failedEnd(
        AiErrorCode.CliApprovalUnavailable,
        `${this.name} would hold ${risky.join(", ")}, which can change things, and nobody can approve a call here`,
      );
      return;
    }
    const turnId = step.ids();
    this.turnId = turnId;
    const isAntigravity = dialect.harness === HarnessId.Antigravity;
    const hostedCall: AcpHostedCall = (kind, input) => readAcpHostedCall(kind, input, (name) => host.offers(name));
    let mapper = new AcpTurnSignals({ turnId, address: context.settings.modelId, hostedCall });
    const seen = new Set<string>();
    const permissionMode = step.permissions ? aiPermissionSettingsEffectiveMode(step.permissions) : AiPermissionMode.Manual;
    const readOnly = step.toolAccess === AiToolAccess.Read || step.permissions?.shellProfile === AiShellProfile.ReadOnly;
    const handlers: AcpClientHandlers = {
      onUpdate: (update) => {
        if (update.sessionUpdate === AcpSessionUpdateKind.ToolCall || update.sessionUpdate === AcpSessionUpdateKind.ToolCallUpdate) {
          seen.add(update.toolCallId);
        }
        host.inbox.put({ type: "update", update } satisfies Item);
      },
      onPermission: (params) => this.permission(host, mapper, seen, params, readOnly, hostedCall),
      onTurnLost: (reason) => host.inbox.put({ type: "lost", reason } satisfies Item),
    };
    const antigravityPermissions = isAntigravity ? antigravityPermissionsFor(permissionMode, readOnly) : null;
    const activeDialect =
      antigravityPermissions?.skipPermissions && !dialect.argv.includes("--dangerously-skip-permissions")
        ? { ...dialect, argv: [...dialect.argv, "--dangerously-skip-permissions"] }
        : dialect;
    const plan = host.hasTools ? await host.open() : null;
    const mcpServers: AcpMcpServer[] =
      plan !== null && plan.url !== ""
        ? [
            {
              type: "http",
              name: AGHA_MCP_SERVER,
              url: plan.url,
              headers: plan.token !== "" ? [{ name: "Authorization", value: `Bearer ${plan.token}` }] : [],
            },
          ]
        : [];
    let client: AcpClient | null = null;
    try {
      const clientOptions: AcpClientOptions = {
        dialect: activeDialect,
        cwd: this.config.cwd,
        handlers,
        mcpServers,
        cancelTimeoutMs: this.config.cancelTimeoutMs,
      };
      const parentEnv = this.config.processEnv ?? process.env;
      client =
        this.config.clientFactory?.(clientOptions) ??
        AcpClient.start({
          ...clientOptions,
          command: this.config.command ?? null,
          env: acpChildEnv(this.config.env ?? dialect.env(parentEnv, this.config.apiKey ?? null), parentEnv),
        });
      this.client = client;
      const resumeId = typeof this.config.options?.resume === "string" ? this.config.options.resume : null;
      let opened;
      try {
        opened = await client.open(resumeId);
      } catch (error) {
        if (error instanceof AcpStartError) {
          yield failedEnd(error.code, error.message);
          return;
        }
        throw error;
      }
      this.sessionId = opened.sessionId;
      mapper.harnessSessionId = opened.sessionId;
      this.resumeNote = opened.resumeNote;
      if (antigravityPermissions !== null) {
        await client.setMode(antigravityPermissions.modeId);
      }
      const model = this.selectedModel;
      const limits = model !== null && model !== "" && await client.setConfigOption("model", model)
        ? documentedHarnessModelLimits(model)
        : undefined;
      if (this.selectedThoughtLevel !== null && this.selectedThoughtLevel !== "") {
        await client.setConfigOption("thought_level", this.selectedThoughtLevel);
      }
      const text = opened.resumed
        ? await continuedConversationPromptResolved(context, step)
        : await conversationPromptResolved(context, step, limits);
      const pending: AiSteer[] = [];
      const active = client;
      let next = text;
      let sent: AiSteer[] = [];
      const acknowledge = (): void => {
        for (const steer of sent) step.steering?.acknowledge(steer);
        sent = [];
      };
      // ACP allows only one prompt at a time. Wait for the actual stop before continuing.
      const unsubscribe = step.steering?.observe((steer) => {
        pending.push(steer);
        if (steer.interrupt && canCancel(active.state)) active.cancel(this.turnId);
      });
      try {
        while (step.cancellation.requested === null) {
          void active.prompt(this.turnId, next).then((outcome) => host.inbox.put({ type: "outcome", outcome } satisfies Item));
          if (pending.some((steer) => steer.interrupt)) active.cancel(this.turnId);
          let end: AiHarnessEnd | undefined;
          for await (const signal of this.read(host, mapper, acknowledge)) {
            if (signal.signal === "harness_end") end = signal;
            else yield signal;
          }
          if (!end) return;
          const interrupted = end.status === AiTurnOutcome.Canceled && pending.some((steer) => steer.interrupt);
          if (!pending.length || step.cancellation.requested !== null || (end.status !== AiTurnOutcome.Completed && !interrupted)) {
            yield end;
            return;
          }
          sent = pending.splice(0);
          next = (await Promise.all(sent.map((steer) => steerPrompt(context, steer.message, step)))).join("\n\n");
          this.turnId = step.ids();
          mapper = new AcpTurnSignals({ turnId: this.turnId, address: context.settings.modelId, hostedCall });
          mapper.harnessSessionId = opened.sessionId;
          seen.clear();
        }
      } finally {
        unsubscribe?.();
      }
    } finally {
      this.client = null;
      if (client !== null) {
        await client.close("the turn ended");
      }
      await host.aclose();
    }
  }

  private async *read(host: AiCliHost, mapper: AcpTurnSignals, acknowledge: () => void): AsyncGenerator<AiHarnessSignal, void, undefined> {
    while (true) {
      const item = await host.inbox.get();
      let end: AiHarnessEnd | null = null;
      let usage = null;
      const out: AiHarnessSignal[] = [];
      if (isItem(item)) {
        if (item.type === "update") {
          acknowledge();
          out.push(...this.tracked(mapper, mapper.update(item.update)));
        } else if (item.type === "lost") {
          end = failedAcpEnd(AiErrorCode.CliNoResult, item.reason);
        } else if (item.outcome.kind === "stopped") {
          acknowledge();
          end = endOfStopReason(item.outcome.stopReason);
          usage = item.outcome.usage ?? null;
        } else if (item.outcome.kind === "lost") {
          end = failedAcpEnd(AiErrorCode.CliNoResult, item.outcome.reason);
        } else {
          end = failedAcpEnd(AiErrorCode.CliApiError, item.outcome.message);
        }
      } else {
        host.stash(item as Parameters<AiCliHost["stash"]>[0]);
      }
      const [released, ended] = host.release(mapper);
      mapper.noteStarted(released);
      yield* out;
      yield* released;
      if (ended) return;
      if (end !== null) {
        yield* mapper.finish(end, usage);
        return;
      }
    }
  }

  private tracked(mapper: AcpTurnSignals, signals: AiHarnessSignal[]): AiHarnessSignal[] {
    mapper.noteStarted(signals);
    return signals;
  }

  private async permission(
    host: AiCliHost,
    mapper: AcpTurnSignals,
    seen: Set<string>,
    params: AcpRequestPermissionParams,
    readOnly: boolean,
    hostedCall: AcpHostedCall,
  ): Promise<AcpRequestPermissionResult> {
    const call = params.toolCall;
    if (!call || typeof call.toolCallId !== "string") return PERMISSION_CANCELLED;
    const id = call.toolCallId;
    if (!seen.has(id)) {
      seen.add(id);
      host.inbox.put({
        type: "update",
        update: {
          sessionUpdate: AcpSessionUpdateKind.ToolCall,
          toolCallId: id,
          title: call.title ?? "",
          kind: call.kind ?? undefined,
          rawInput: call.rawInput,
        },
      } satisfies Item);
    }
    const hosted = hostedCall(call.kind, call.rawInput);
    const { name, input } = hosted ?? { name: toolNameOfKind(call.kind), input: toolInputOf(call.rawInput, call.title) };
    if (readOnly && hosted === null && isBlockedByReadOnly(call.kind, input)) {
      return permissionOutcome(params.options ?? [], false);
    }
    if (hosted !== null && host.starts(name)) {
      return permissionOutcome(params.options ?? [], true);
    }
    mapper.waitsForPerson.add(id);
    const verdict = await host.approve({
      toolName: name,
      input,
      toolUseId: id,
    });
    return permissionOutcome(params.options ?? [], verdict.allow);
  }
}

function isBlockedByReadOnly(
  kind: AcpToolKind | null | undefined,
  input: Record<string, unknown>,
): boolean {
  if (kind === AcpToolKind.Edit || kind === AcpToolKind.Delete || kind === AcpToolKind.Move) {
    return true;
  }
  if (kind === AcpToolKind.Execute) {
    const lines = commandLinesOf(input);
    if (lines.length === 0) return true;
    return lines.some((line) => classifyCommand(line, { readOnlyGh: true }).risk !== "safe");
  }
  return false;
}
