import {
  AGHA_MCP_SERVER,
  AiCallErrorKind,
  AiErrorCode,
  AiResolvedTextSettingsSchema,
  HarnessId,
  aiCallError,
  aiReasoningEffortToStandard,
} from "@agent-harness/core/Authoring";
import { resolve } from "node:path";
import { adaptReasoningEffort } from "@agent-harness/core/ModelSelection";
import { applyTurnSettings, isAppliedTurnSettings } from "../TurnSettings";
import {
  AiCliHost,
  AiTurnOutcome,
  nativeSteer,
  promptImages,
  promptContextResolved,
  AiPermissionMode,
  AiShellProfile,
  AiToolAccess,
  aiPermissionSettingsEffectiveMode,
  classifyCommand,
  commandLinesOf,
  failedEnd,
  aiHarnessCapabilities,
  aiHarnessEnd,
  aiHarnessReported,
  AiSteerDeliveryUncertainty,
  AiSignalHarness,
  type IAiCliNaming,
  type IAiHarnessServices,
  SteerSentKind,
  claimSteer,
  type SteerClaim,
  type AiSteer,
  type AiHarnessEnd,
  type AiHarnessSignal,
  type AiAgentContext,
  compactedForReplay,
  replayHistoryOf,
  conversationPrompt,
  continuedConversationPrompt,
} from "@agent-harness/agent/Authoring";
import {
  AcpSessionUpdateKind,
  AcpStopReason,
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
import { assertOpenCodeOptions, selectOpenCodeOptions } from "./OpenCodeSelection";
import { documentedHarnessModelLimits } from "../availability/KnownModelLimits";

export type AcpHarnessOptions = {
  readonly dialect: AcpDialect;
  readonly cwd: string;
  /** Accepted for host scoping. ACP has no standard native state-root parameter. */
  readonly stateDir?: string | null;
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

function updateMessageId(update: AcpSessionUpdate): string | null {
  const found = (update as { messageId?: unknown }).messageId;
  return typeof found === "string" && found !== "" ? found : null;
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
    if (this.config.dialect.harness === HarnessId.OpenCode) {
      this.selectedModel = null;
      this.selectedThoughtLevel = null;
      if (typeof model !== "string" || model === "" || model.includes(":")) {
        return aiCallError({ kind: AiCallErrorKind.Request, code: AiErrorCode.InvalidRequest, message: "OpenCode requires an exact native model id", retryable: false });
      }
      const unsupported = Object.keys(values).filter(key => key !== "reasoning" && values[key] !== undefined);
      if (unsupported.length > 0) {
        return aiCallError({ kind: AiCallErrorKind.Request, code: AiErrorCode.InvalidRequest, message: "OpenCode ACP does not support turn options: " + unsupported.join(", "), retryable: false });
      }
      const parsed = AiResolvedTextSettingsSchema.safeParse({ maxOutputTokens: 8192, ...values, reasoning: values.reasoning === undefined ? "low" : values.reasoning, modelId: model });
      if (!parsed.success) return aiCallError({ kind: AiCallErrorKind.Request, code: AiErrorCode.InvalidRequest, message: "Invalid OpenCode turn settings", retryable: false });
      this.selectedModel = model;
      // ACP validates this exact native variant after selecting the model; no effort rounding.
      this.selectedThoughtLevel = parsed.data.reasoning ?? "low";
      return parsed.data;
    }
    const chosen = typeof model === "string" && model !== "" && !model.includes(":") ? model : this.config.model ?? null;
    this.selectedModel = chosen;
    this.selectedThoughtLevel = null;
    const applied = applyTurnSettings({ label: this.config.dialect.displayName, model: chosen, reportedModel: chosen ?? model, values, efforts: { supportedEfforts: ["low", "medium", "high", "xhigh"] } });
    if (!isAppliedTurnSettings(applied)) return applied;
    this.selectedThoughtLevel = applied.effort === "max" ? "xhigh" : applied.effort;
    return applied.settings;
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
    this.sessionId = null;
    this.resumeNote = null;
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
      const options = this.config.options;
      const resumeCwd = options?.resumeCwd ?? options?.resume_cwd;
      const cwdChanged = typeof resumeCwd === "string" && resolve(resumeCwd) !== resolve(this.config.cwd);
      const resumeId = !cwdChanged && typeof options?.resume === "string" && options.resume !== "" ? options.resume : null;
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
      this.resumeNote = opened.resumeNote ?? (cwdChanged ? "The native session cwd changed; a new ACP session was started" : null);
      if (this.config.stateDir) {
        this.resumeNote = [this.resumeNote, "ACP has no standard scoped state-root binding; native persistence uses the agent's own store"].filter(Boolean).join("; ");
      }
      yield aiHarnessReported({ sessionId: opened.sessionId, resumeNote: this.resumeNote });
      if (antigravityPermissions !== null) {
        await client.setMode(antigravityPermissions.modeId);
      }
      const model = this.selectedModel;
      let limits;
      if (dialect.harness === HarnessId.OpenCode) {
        try {
          if (model === null || model === "" || model.includes(":")) throw new Error("OpenCode requires an exact native model id before dispatch");
          if (context.settings.modelId !== model) throw new Error("OpenCode selected model differs from the turn model");
          await selectOpenCodeOptions(client, model, this.selectedThoughtLevel);
          limits = documentedHarnessModelLimits(model);
        } catch (error) {
          if (step.cancellation.requested !== null) {
            yield aiHarnessEnd(AiTurnOutcome.Canceled, { reason: step.cancellation.requested });
            return;
          }
          yield failedEnd(AiErrorCode.InvalidRequest, error instanceof Error ? error.message : "OpenCode selection failed");
          return;
        }
      } else {
        limits = model !== null && model !== "" && await client.setConfigOption("model", model)
          ? documentedHarnessModelLimits(model)
          : undefined;
        if (this.selectedThoughtLevel !== null && this.selectedThoughtLevel !== "") {
          await client.setConfigOption("thought_level", this.selectedThoughtLevel);
        }
      }
      const supportsImages = opened.agent.agentCapabilities?.promptCapabilities?.image === true;
      const requestedReplay = typeof options?.replayHistory === "boolean" ? options.replayHistory : replayHistoryOf(context.settings.operations);
      const lostResume = resumeId !== null && !opened.resumed;
      const replayHistory = opened.resumed
        ? options?.replayHistory === true
        : requestedReplay || lostResume;
      const replayFromMessageId = opened.resumed && typeof options?.replayFromMessageId === "string" ? options.replayFromMessageId : null;
      const resolved = await promptContextResolved(context, step.files, supportsImages, { replayHistory, replayFromMessageId });
      const replayed = yield* compactedForReplay(resolved, step, replayHistory ? {
        limits,
        replayFromMessageId,
        ...(options?.replayHistory === true || lostResume ? { force: true } : {}),
      } : null);
      const text = replayHistory
        ? conversationPrompt(replayed, limits, { replayHistory: true, replayFromMessageId })
        : opened.resumed ? continuedConversationPrompt(replayed) : conversationPrompt(replayed, limits, { replayHistory: false });
      const pending: AiSteer[] = [];
      const active = client;
      let next = { text, images: supportsImages ? promptImages(resolved) : [] };
      const staleMessageIds = new Set<string>();
      let attemptMessageIds = new Set<string>();
      let cancelledTurn: string | null = null;
      let claim: SteerClaim | null = null;
      const requestCancel = (): void => {
        if (!canCancel(active.state)) return;
        cancelledTurn = this.turnId;
        active.cancel(this.turnId);
      };
      const holdActive = async (cause: AiSteerDeliveryUncertainty): Promise<void> => {
        await claim?.settle({ kind: SteerSentKind.Uncertain, cause });
      };
      const settleOutcome = async (outcome: AcpPromptOutcome): Promise<void> => {
        if (claim === null) return;
        if (outcome.kind === "lost") {
          await holdActive(AiSteerDeliveryUncertainty.TerminalExit);
          return;
        }
        if (outcome.kind === "failed" || outcome.stopReason === AcpStopReason.Refusal || outcome.stopReason === AcpStopReason.Cancelled) {
          await holdActive(AiSteerDeliveryUncertainty.AmbiguousWrite);
          return;
        }
        await claim.settle({ kind: SteerSentKind.Accepted });
      };
      const settleTurnLost = async (): Promise<void> => {
        await holdActive(AiSteerDeliveryUncertainty.TerminalExit);
      };
      // ACP allows only one prompt at a time. Wait for the actual stop before continuing.
      const unsubscribe = step.steering?.observe((steer) => {
        pending.push(steer);
        if (steer.interrupt) requestCancel();
      });
      let firstPrompt = true;
      try {
        while (true) {
          if (step.cancellation.requested !== null) {
            // Claimed and not yet sent: the steer goes back to the queue.
            await claim?.settle({ kind: SteerSentKind.Unused });
            claim = null;
            yield aiHarnessEnd(AiTurnOutcome.Canceled, { reason: step.cancellation.requested });
            return;
          }
          if (dialect.harness === HarnessId.OpenCode) {
            try {
              assertOpenCodeOptions(active, model!, this.selectedThoughtLevel ?? "low");
            } catch (error) {
              await claim?.settle({ kind: SteerSentKind.Unused });
              claim = null;
              yield failedEnd(AiErrorCode.InvalidRequest, error instanceof Error ? error.message : "OpenCode selection changed");
              return;
            }
          }
          cancelledTurn = null;
          attemptMessageIds = new Set<string>();
          void active.prompt(this.turnId, next.text, next.images).then((outcome) => host.inbox.put({ type: "outcome", outcome } satisfies Item));
          if (firstPrompt && pending.some((steer) => steer.interrupt)) requestCancel();
          firstPrompt = false;
          let end: AiHarnessEnd | undefined;
          for await (const signal of this.read(host, mapper, settleOutcome, settleTurnLost, staleMessageIds, attemptMessageIds)) {
            if (signal.signal === "harness_end") end = signal;
            else yield signal;
          }
          if (!end) return;
          for (const id of attemptMessageIds) staleMessageIds.add(id);
          const held = claim !== null && !claim.applied;
          claim = null;
          if (step.cancellation.requested !== null) {
            yield aiHarnessEnd(AiTurnOutcome.Canceled, { reason: step.cancellation.requested });
            return;
          }
          const interrupted = end.status === AiTurnOutcome.Canceled && cancelledTurn === this.turnId;
          if (!pending.length || held || (end.status !== AiTurnOutcome.Completed && !interrupted)) {
            yield end;
            return;
          }
          const head = pending[0];
          if (head === undefined) {
            yield end;
            return;
          }
          const converted = await nativeSteer(context, head.message, step, supportsImages);
          if (step.cancellation.requested !== null) {
            yield aiHarnessEnd(AiTurnOutcome.Canceled, { reason: step.cancellation.requested });
            return;
          }
          const claimed = await claimSteer(step, head, () => step.cancellation.requested === null);
          if (claimed === null) {
            if (step.cancellation.requested !== null) yield aiHarnessEnd(AiTurnOutcome.Canceled, { reason: step.cancellation.requested });
            else yield end;
            return;
          }
          pending.shift();
          claim = claimed;
          next = converted;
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

  private async *read(
    host: AiCliHost,
    mapper: AcpTurnSignals,
    settleOutcome: (outcome: AcpPromptOutcome) => Promise<void>,
    settleTurnLost: () => Promise<void>,
    staleMessageIds: ReadonlySet<string>,
    attemptMessageIds: Set<string>,
  ): AsyncGenerator<AiHarnessSignal, void, undefined> {
    while (true) {
      const item = await host.inbox.get();
      let end: AiHarnessEnd | null = null;
      let usage = null;
      const out: AiHarnessSignal[] = [];
      if (isItem(item)) {
        if (item.type === "update") {
          const messageId = updateMessageId(item.update);
          if (messageId === null || !staleMessageIds.has(messageId)) {
            if (messageId !== null) attemptMessageIds.add(messageId);
            out.push(...this.tracked(mapper, mapper.update(item.update)));
          }
        } else if (item.type === "lost") {
          await settleTurnLost();
          end = failedAcpEnd(AiErrorCode.CliNoResult, item.reason);
        } else if (item.outcome.kind === "stopped") {
          await settleOutcome(item.outcome);
          end = endOfStopReason(item.outcome.stopReason);
          usage = item.outcome.usage ?? null;
        } else if (item.outcome.kind === "lost") {
          await settleOutcome(item.outcome);
          end = failedAcpEnd(AiErrorCode.CliNoResult, item.outcome.reason);
        } else {
          await settleOutcome(item.outcome);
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
        for (const signal of mapper.finish(end, usage)) {
          yield signal.signal === "harness_reported" ? { ...signal, resumeNote: this.resumeNote } : signal;
        }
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
