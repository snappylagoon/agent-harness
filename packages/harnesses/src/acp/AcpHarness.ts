/**
 * `AcpHarness`: an ACP agent (Grok, Antigravity) as a harness. The loop is the agent's; we report what it does as signals.
 *
 * One instance runs one turn at a time. A turn: refuse to start when the agent could write and nobody can approve
 * (`cli_approval_unavailable`, as `CliHarness` does), start the agent, open a session (new, or loaded to resume),
 * send the prompt, and read one queue: `session/update`s, the asks and answers of `AiHost` (a permission request
 * waits for a person), and the way the prompt ended. Everything reaches `drive` as `AiHarnessSignal`s.
 *
 * Capabilities are honest. `approvals: "hold"` because the agent asks `session/request_permission` and we hold its
 * answer for a person. UNCONFIRMED for Grok and Antigravity until the live gate: no vendor login was available to confirm that the
 * real `grok agent stdio` or `agy acp` asks permission before a write. `graph`, `suspend` and `graphEvents` are false. Not
 * `CLI_CAPABILITIES`.
 *
 * `stop()` asks the agent to cancel (the `session/cancel` notification). When it does not confirm in time, the client
 * kills the process tree (`taskkill /T /F` on Windows). With no turn running it kills at once.
 */
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { aiMessageSentText } from "@agent-harness/core/Messages";
import { AiHost, failedEnd } from "@agent-harness/agent/harness/Host";
import { aiHarnessCapabilities, AiSignalHarness } from "@agent-harness/agent/harness/Port";
import type { IAiHarnessServices } from "@agent-harness/agent/harness/Services";
import type { AiHarnessEnd, AiHarnessSignal } from "@agent-harness/agent/harness/Signals";
import type { AiAgentContext } from "@agent-harness/agent/records/Context";
import { conversationPrompt } from "@agent-harness/agent/harness/cli/Prompt";
import {
  AcpSessionUpdateKind,
  type AcpRequestPermissionParams,
  type AcpRequestPermissionResult,
  type AcpSessionUpdate,
} from "@agent-harness/acp";
import { acpChildEnv } from "./AcpProcess";
import { AcpClient, AcpStartError, type AcpClientHandlers, type AcpClientOptions, type AcpPromptOutcome } from "./AcpClient";
import {
  ACP_TOOL_NAMES,
  AcpTurnSignals,
  endOfStopReason,
  failedAcpEnd,
  PERMISSION_CANCELLED,
  permissionOutcome,
  toolInputOf,
  toolNameOfKind,
} from "./AcpSignals";
import { canCancel } from "./AcpSession";
import type { AcpDialect } from "./Dialect";

export type AcpHarnessOptions = {
  readonly dialect: AcpDialect;
  readonly cwd: string;
  /** Replaces the executable (a stub, or a path found by the probe). */
  readonly command?: readonly string[] | null;
  /** The child's whole environment, when the caller built it; none: the dialect's allowlist of `processEnv`. */
  readonly env?: Readonly<Record<string, string>> | null;
  /** A resolved `XAI_API_KEY`-style secret value for the API-key route; none: the person's own login. */
  readonly apiKey?: string | null;
  /** The process environment the allowlist is taken from (tests give their own). */
  readonly processEnv?: Readonly<Record<string, string | undefined>>;
  /** `resume` is the agent's session id from an earlier turn; it is used only with `session/load`. */
  readonly options?: Readonly<Record<string, unknown>> | null;
  readonly cancelTimeoutMs?: number;
  /** Tests: build the client over a scripted peer instead of a process. */
  readonly clientFactory?: (options: AcpClientOptions) => AcpClient;
};

type Item =
  | { readonly type: "update"; readonly update: AcpSessionUpdate }
  | { readonly type: "outcome"; readonly outcome: AcpPromptOutcome }
  | { readonly type: "lost"; readonly reason: string };

const IDENTITY_NAMING = { cliTool: (tool: string): string => tool, plain: (tool: string): string => tool };

function isItem(value: unknown): value is Item {
  return typeof value === "object" && value !== null && "type" in value;
}

export class AcpHarness extends AiSignalHarness {
  override capabilities = aiHarnessCapabilities({
    approvals: "hold",
    needs: new Set(["cli", "filesystem"]),
  });

  /** Why the last requested resume did not happen, for a person; `null` otherwise. */
  resumeNote: string | null = null;

  /** The agent's session id of the last turn: what `options.resume` takes next time. */
  sessionId: string | null = null;

  private host: AiHost | null = null;
  private client: AcpClient | null = null;
  private turnId = "";

  constructor(private readonly config: AcpHarnessOptions) {
    super();
    this.name = config.dialect.harness;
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
    const host = new AiHost(IDENTITY_NAMING, step, ACP_TOOL_NAMES, { context });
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
    const mapper = new AcpTurnSignals({ turnId, address: context.settings.modelId });
    const seen = new Set<string>();
    const handlers: AcpClientHandlers = {
      onUpdate: (update) => {
        if (update.sessionUpdate === AcpSessionUpdateKind.ToolCall || update.sessionUpdate === AcpSessionUpdateKind.ToolCallUpdate) {
          seen.add(update.toolCallId);
        }
        host.inbox.put({ type: "update", update } satisfies Item);
      },
      onPermission: (params) => this.permission(host, mapper, seen, params),
      onTurnLost: (reason) => host.inbox.put({ type: "lost", reason } satisfies Item),
    };
    const clientOptions: AcpClientOptions = {
      dialect,
      cwd: this.config.cwd,
      handlers,
      cancelTimeoutMs: this.config.cancelTimeoutMs,
    };
    const parentEnv = this.config.processEnv ?? process.env;
    const client =
      this.config.clientFactory?.(clientOptions) ??
      AcpClient.start({
        ...clientOptions,
        command: this.config.command ?? null,
        env: acpChildEnv(this.config.env ?? dialect.env(parentEnv, this.config.apiKey ?? null), parentEnv),
      });
    this.client = client;
    try {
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
      this.resumeNote = opened.resumeNote;
      const text = opened.resumed ? firstUserText(context) : conversationPrompt(context);
      void client.prompt(turnId, text).then((outcome) => host.inbox.put({ type: "outcome", outcome } satisfies Item));
      yield* this.read(host, mapper);
    } finally {
      this.client = null;
      await client.close("the turn ended");
    }
  }

  private async *read(host: AiHost, mapper: AcpTurnSignals): AsyncGenerator<AiHarnessSignal, void, undefined> {
    while (true) {
      const item = await host.inbox.get();
      let end: AiHarnessEnd | null = null;
      const out: AiHarnessSignal[] = [];
      if (isItem(item)) {
        if (item.type === "update") {
          out.push(...this.tracked(mapper, mapper.update(item.update)));
        } else if (item.type === "lost") {
          end = failedAcpEnd(AiErrorCode.CliNoResult, item.reason);
        } else if (item.outcome.kind === "stopped") {
          end = endOfStopReason(item.outcome.stopReason);
        } else if (item.outcome.kind === "lost") {
          end = failedAcpEnd(AiErrorCode.CliNoResult, item.outcome.reason);
        } else {
          end = failedAcpEnd(AiErrorCode.CliApiError, item.outcome.message);
        }
      } else {
        host.stash(item as Parameters<AiHost["stash"]>[0]);
      }
      const [released, ended] = host.release(mapper);
      mapper.noteStarted(released);
      yield* out;
      yield* released;
      if (ended) return;
      if (end !== null) {
        yield* mapper.finish(end);
        return;
      }
    }
  }

  private tracked(mapper: AcpTurnSignals, signals: AiHarnessSignal[]): AiHarnessSignal[] {
    mapper.noteStarted(signals);
    return signals;
  }

  /** A permission request: the call is made known, a person is asked, and the answer picks an option. */
  private async permission(
    host: AiHost,
    mapper: AcpTurnSignals,
    seen: Set<string>,
    params: AcpRequestPermissionParams,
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
    mapper.waitsForPerson.add(id);
    const verdict = await host.approve({
      toolName: toolNameOfKind(call.kind),
      input: toolInputOf(call.rawInput, call.title),
      toolUseId: id,
    });
    return permissionOutcome(params.options ?? [], verdict.allow);
  }
}

function firstUserText(context: AiAgentContext): string {
  const first = context.turn.messages[0];
  return first !== undefined ? aiMessageSentText(first) : "";
}
