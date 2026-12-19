import { spawn } from "node:child_process";

import { AcpConnection, AcpDiagnosticKind, acpDuplexFromNodeStreams } from "@agent-harness/acp";
import { CliHarness } from "@agent-harness/agent/harness/cli/Harness";
import type { CliHarnessOptions } from "@agent-harness/agent/harness/cli/Harness";
import { aiCliExit, stopProcess } from "@agent-harness/agent/harness/cli/Process";
import { AiPermissionMode, AiShellProfile, AiToolAccess, aiPermissionSettingsEffectiveMode, launchable, aiHarnessCapabilities, type AiHarnessCapabilities, type IAiHarnessServices } from "@agent-harness/agent";
import type { AsyncQueue } from "@agent-harness/agent/harness/Queue";

import { approvalReplyOf, approvalRequestOf } from "./Approvals";
import { CodexBinding, codexPermissionsFor } from "./Binding";
import { discoverCodexModels, hasChatGptAccount } from "./Account";
import { CodexModelRouteKind, nativeCodexModelId, type CodexModelRoute } from "./Protocol";
import { AiResolvedTextSettingsSchema, aiCallError, AiCallErrorKind, AiErrorCode, aiReasoningEffortToStandard } from "@agent-harness/core";
import { adaptReasoningEffort } from "@agent-harness/core/ModelSelection";
import {
  CODEX_CLIENT,
  CodexApprovalPolicy,
  CodexApprovalRequest,
  CodexMethod,
  CodexNotification,
  CodexQuietNotification,
  CodexTurnStatus,
} from "./Protocol";
import { CodexEventKind, IDLE, isInFlight, reduceTurn, CodexPhase } from "./Turn";
import type { CodexTurnEvent, CodexTurnState } from "./Turn";

/** What the Codex harness reports of itself: approvals held (server requests are put to a person), needing a CLI and a filesystem. */
export const CODEX_CAPABILITIES: AiHarnessCapabilities = aiHarnessCapabilities({
  approvals: "hold",
  needs: new Set(["cli", "filesystem"]),
});

/** Milliseconds a `turn/interrupt` is given to end the turn before the process is killed. */
const INTERRUPT_GRACE_MS = 5_000;
const WATCH_MS = 250;
const STDERR_LIMIT = 16_000;

type Row = Record<string, unknown>;

function rowOf(value: unknown): Row {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Row) : {};
}

/** Why a wait ended without its answer. */
class Halt extends Error {
  constructor(readonly reason: "exited" | "aborted" | "deadline") {
    super(`halted: ${reason}`);
  }
}

/**
 * Codex as the loop, over `codex app-server`: JSON-RPC both ways on stdio. It is a `CliHarness` (the route, the model
 * gateway, the version check, our MCP endpoint, the host and the normaliser are the shared ones) whose process is not
 * "write the prompt, read lines" but a conversation: `initialize`, `thread/start` (or `thread/resume`), `turn/start`, the
 * notifications read into events (`Reader.ts`), and the server's approval requests answered by `AiCliHost.approve`.
 *
 * | Trigger | Does |
 * |---|---|
 * | the turn's deadline (held time left out) | `turn/interrupt`, then after a grace the process tree is killed; the end is `exhausted` |
 * | `stop()` (a cancel) | the tree is killed; nothing more is reported |
 * | the process exits mid-turn | the end is `failed`, with what it said on stderr |
 * | `turn/completed` | the process is stopped (one server per turn); the end follows the turn's status |
 *
 * The state of the turn is `Turn.ts`'s reducer: the harness reads it to know whether a turn is there to interrupt.
 */
export class CodexAppServerHarness extends CliHarness {
  override capabilities = CODEX_CAPABILITIES;

  private readonly codex: CodexBinding;
  private accountModel: string | null = null;
  private accountEffort: string | null = null;
  private permissionMode: AiPermissionMode = AiPermissionMode.Manual;
  private readOnly = false;

  constructor(config: CliHarnessOptions, binding: CodexBinding = new CodexBinding()) {
    super(binding, config);
    this.codex = binding;
    const route = this.options.codexRoute as CodexModelRoute | undefined;
    if (route?.kind === CodexModelRouteKind.Account) this.accountModel = route.modelId;
  }

  async textSettings(model: string, values: Readonly<Record<string, unknown>>) {
    const route = this.options.codexRoute as CodexModelRoute | undefined;
    if (route?.kind !== CodexModelRouteKind.Account) return null;
    // Context bookkeeping only: the native CLI owns its generation limits and model capabilities.
    this.accountModel = nativeCodexModelId(model) ?? route.modelId;
    const result = AiResolvedTextSettingsSchema.safeParse({ modelId: this.accountModel ?? model, maxOutputTokens: 8192, ...values });
    this.accountEffort = null;
    if (!result.success) return aiCallError({ kind: AiCallErrorKind.Request, code: AiErrorCode.InvalidRequest, message: "Invalid Codex account turn settings", retryable: false });
    if (result.data.reasoning !== undefined) {
      const models = await discoverCodexModels({ command: this.command, env: this.env });
      const capabilities = models.find(item => item.id === this.accountModel)?.reasoning;
      const effort = adaptReasoningEffort(result.data.reasoning, capabilities ?? {});
      if (effort === undefined) return aiCallError({ kind: AiCallErrorKind.Request, code: AiErrorCode.InvalidRequest, message: "The selected Codex model does not advertise support for this reasoning choice", retryable: false });
      this.accountEffort = aiReasoningEffortToStandard(effort);
    }
    return result.data;
  }

  /**
   * Codex may ask before `shell` and `apply_patch` whatever the turn's tools are (a command outside the sandbox asks), so when
   * someone can approve the host knows them as built-ins that ask: a call to one then waits for the person, as it must. With no
   * approver they stay out: the host's refusal then counts only what the turn named, and an ask is answered no.
   */
  protected override builtinsFor(step: IAiHarnessServices): string[] {
    this.permissionMode = step.permissions ? aiPermissionSettingsEffectiveMode(step.permissions) : AiPermissionMode.Manual;
    this.readOnly = step.toolAccess === AiToolAccess.Read || step.permissions?.shellProfile === AiShellProfile.ReadOnly;
    const named = super.builtinsFor(step);
    return step.approver === null ? named : [...new Set([...named, ...this.codex.codingTools])];
  }

  protected override async pump(
    argv: readonly string[],
    env: Readonly<Record<string, string>>,
    prompt: string | null,
    inbox: AsyncQueue<unknown>,
    deadline: number | null,
    held: () => number,
    signal: AbortSignal,
  ): Promise<void> {
    try {
      await this.session(argv, env, prompt ?? "", inbox, deadline, held, signal);
    } catch (error) {
      // a process that could not start: the turn must still end
      const name = error instanceof Error ? error.name : "Error";
      const message = error instanceof Error ? error.message : String(error);
      if (!signal.aborted) {
        inbox.put(aiCliExit(null, `${name}: ${message}`));
      }
    }
  }

  private async session(
    argv: readonly string[],
    env: Readonly<Record<string, string>>,
    prompt: string,
    inbox: AsyncQueue<unknown>,
    deadline: number | null,
    held: () => number,
    signal: AbortSignal,
  ): Promise<void> {
    const [given, ...rest] = argv;
    if (given === undefined) {
      throw new Error("the app-server needs a command");
    }
    const { command, args } = launchable(given, rest);
    const child = spawn(command, [...args], {
      cwd: this.cwd,
      env: { ...env },
      stdio: ["pipe", "pipe", "pipe"],
      detached: process.platform !== "win32",
      windowsHide: true,
    });
    let exited = false;
    let exitCode: number | null = null;
    let spawnError: Error | null = null;
    let stderr = "";
    child.stderr?.on("data", (chunk: Uint8Array) => {
      // the last of it: a CLI says why it failed at the end
      stderr = (stderr + Buffer.from(chunk).toString("utf-8")).slice(-STDERR_LIMIT);
    });
    child.stdin?.on("error", () => {
      // a server that exited without reading: the exit says why
    });
    let wakeExit: () => void = () => undefined;
    const exitedPromise = new Promise<void>((resolve) => {
      wakeExit = resolve;
    });
    child.on("exit", (code) => {
      exited = true;
      exitCode = code;
      wakeExit();
    });
    child.on("error", (error) => {
      spawnError = error;
      exited = true;
      wakeExit();
    });

    // the turn's state, moved only by `reduceTurn`
    let state: CodexTurnState = IDLE;
    const move = (event: CodexTurnEvent): void => {
      state = reduceTurn(state, event);
    };
    let turnDone: () => void = () => undefined;
    const turnDonePromise = new Promise<void>((resolve) => {
      turnDone = resolve;
    });

    const began = Date.now();
    const timeLeft = (): number | null =>
      deadline === null ? null : began + (deadline + held()) * 1000 - Date.now();
    let timer: ReturnType<typeof setInterval> | null = null;
    const watch = new Promise<Halt["reason"]>((resolve) => {
      void exitedPromise.then(() => resolve("exited"));
      if (signal.aborted) resolve("aborted");
      signal.addEventListener("abort", () => resolve("aborted"), { once: true });
      timer = setInterval(() => {
        const left = timeLeft();
        if (left !== null && left <= 0) resolve("deadline");
      }, WATCH_MS);
    });
    let halted: Halt["reason"] | null = null;
    void watch.then((reason) => {
      halted = reason;
    });
    /** `p`, unless the process exits, the turn is stopped or its time is out first. */
    const until = <T>(p: Promise<T>): Promise<T> =>
      Promise.race([
        p,
        watch.then((reason): never => {
          throw new Halt(reason);
        }),
      ]);

    const duplex = acpDuplexFromNodeStreams(child.stdout as never, child.stdin as never);
    const connection = new AcpConnection(duplex, {
      omitJsonRpcHeader: true,
      onDiagnostic: (d) => {
        // a notification or a frame this harness does not read is kept, never dropped
        if (d.kind === AcpDiagnosticKind.UnhandledNotification) {
          inbox.put(JSON.stringify({ method: d.method }));
        } else if (d.kind === AcpDiagnosticKind.FrameError) {
          inbox.put(d.error.line);
        }
      },
    });

    const lines = Object.values(CodexNotification) as string[];
    for (const method of lines) {
      connection.onNotification(method, (params) => {
        inbox.put(JSON.stringify({ method, params }));
        if (method === CodexNotification.TurnStarted) {
          move({ kind: CodexEventKind.TurnStarted, turnId: String(rowOf(rowOf(params).turn).id ?? "") });
        } else if (method === CodexNotification.TurnCompleted) {
          const turn = rowOf(rowOf(params).turn);
          move({
            kind: CodexEventKind.TurnCompleted,
            turnId: String(turn.id ?? ""),
            status: String(turn.status ?? CodexTurnStatus.Completed) as CodexTurnStatus,
          });
          turnDone();
        }
      });
    }
    for (const method of Object.values(CodexQuietNotification)) {
      connection.onNotification(method, () => undefined);
    }
    for (const method of Object.values(CodexApprovalRequest)) {
      connection.onRequest(method, async (params, ctx) => {
        const host = this.host;
        const request = approvalRequestOf(method, params);
        move({ kind: CodexEventKind.ApprovalRequested, requestId: request.toolUseId });
        try {
          const verdict = host === null ? { allow: false, message: "no host" } : await host.approve(request);
          return approvalReplyOf(method, params, verdict, signal.aborted || ctx.signal.aborted);
        } finally {
          move({ kind: CodexEventKind.ApprovalAnswered, requestId: request.toolUseId });
        }
      });
    }

    let threadId = "";
    let turnId = "";
    let timedOut = false;
    let failure: string | null = null;
    move({ kind: CodexEventKind.Spawned });
    try {
      const route = this.options.codexRoute as CodexModelRoute | undefined;
      const { approvalPolicy, sandbox } = codexPermissionsFor(this.permissionMode, this.options, this.codex.codingTools, this.readOnly);
      const options = { cwd: this.cwd, approvalPolicy, sandbox, ...(route?.kind === CodexModelRouteKind.Account ? { modelProvider: "openai", ...(this.accountModel === null ? {} : { model: this.accountModel }) } : {}) };
      await until(connection.request(CodexMethod.Initialize, { clientInfo: CODEX_CLIENT, capabilities: { experimentalApi: false } }));
      connection.notify(CodexMethod.Initialized, {});
      move({ kind: CodexEventKind.Initialized });
      if (route?.kind === CodexModelRouteKind.Account && !hasChatGptAccount(await until(connection.request(CodexMethod.AccountRead, { refreshToken: false })))) {
        throw new Error("Codex needs a ChatGPT account login. Sign in with codex login in the selected Codex home, then refresh Settings > Harnesses.");
      }
      const resume = typeof this.options.resume === "string" && this.options.resume !== "" ? this.options.resume : null;
      const started = rowOf(
        await until(
          resume !== null
            ? connection.request(CodexMethod.ThreadResume, { threadId: resume, ...options })
            : connection.request(CodexMethod.ThreadStart, options),
        ),
      );
      threadId = String(rowOf(started.thread).id ?? resume ?? "");
      // the session id for the record, whether or not the server also says it with `thread/started`
      inbox.put(JSON.stringify({ method: CodexNotification.ThreadStarted, params: { thread: { id: threadId } } }));
      move({ kind: CodexEventKind.ThreadStarted, threadId });
      const turn = rowOf(
        await until(connection.request(CodexMethod.TurnStart, { threadId, ...(this.accountEffort === null ? {} : { effort: this.accountEffort }), input: [{ type: "text", text: prompt }] })),
      );
      turnId = String(rowOf(turn.turn).id ?? "");
      move({ kind: CodexEventKind.TurnStarted, turnId });
      await until(Promise.race([turnDonePromise, exitedPromise]));
    } catch (error) {
      if (error instanceof Halt) {
        if (error.reason === "deadline") {
          timedOut = true;
          await this.interrupt(connection, state, threadId, turnId, turnDonePromise, move);
        }
      } else {
        failure = error instanceof Error ? error.message : String(error);
      }
    } finally {
      if (timer !== null) clearInterval(timer);
      connection.close("the turn ended");
      // the process and its tree are stopped before this ends
      await stopProcess(child, () => exited);
    }
    if (halted === "aborted" && signal.aborted) {
      return;
    }
    if (spawnError !== null) {
      throw spawnError;
    }
    move({ kind: CodexEventKind.ProcessExited, code: exitCode });
    const finished = state.phase === CodexPhase.Closed || state.phase === CodexPhase.Completed;
    const said = [failure, stderr].filter((part) => part !== null && part !== "").join("\n");
    if (timedOut) {
      inbox.put(aiCliExit(null, stderr, true));
    } else if (finished && failure === null) {
      inbox.put(aiCliExit(0, stderr, false));
    } else {
      inbox.put(aiCliExit(exitCode ?? 1, said, false));
    }
  }

  /** The turn's time is out: ask the server to stop it, and give it a moment to say so. */
  private async interrupt(
    connection: AcpConnection,
    state: CodexTurnState,
    threadId: string,
    turnId: string,
    turnDone: Promise<void>,
    move: (event: CodexTurnEvent) => void,
  ): Promise<void> {
    if (!isInFlight(state) || turnId === "") {
      return;
    }
    move({ kind: CodexEventKind.InterruptRequested });
    const grace = new Promise<void>((resolve) => setTimeout(resolve, INTERRUPT_GRACE_MS));
    try {
      await Promise.race([connection.request(CodexMethod.TurnInterrupt, { threadId, turnId }), grace]);
      await Promise.race([turnDone, grace]);
    } catch {
      // the connection is gone: the process is stopped next
    }
  }
}
