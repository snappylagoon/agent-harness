import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { AiToolErrorKind, BuiltinTool, aiToolCompleted, aiToolFailedWith, builtinTools, holdsSecrets } from "@agent-harness/agent";
import type { IAiToolRuntime, AiToolInvocation, AiToolList, AiToolOutcome, AiToolSpec } from "@agent-harness/agent";
import { AiErrorCode, SelfEditCommandPurpose, SelfEditExecutionMode, SelfEditRunRole, newId } from "@agent-harness/core";
import type { SelfEditCommandScope } from "@agent-harness/core";
import type { SelfEditPreparationReceipt } from "./Prepare";
import { noLinks } from "./SecretFiles";
import { selfEditCommandDigest } from "./Command";
import { runSelfEditOwnedProcess, type SelfEditOperationIntent, type SelfEditOperationReceipt, type SelfEditProcessIdentity } from "./NativeProcess";

export interface SelfEditOperationOwner {
  readonly consumersStopped: boolean;
  readonly operationReceipts: readonly SelfEditOperationReceipt[];
  readonly operationIntents: readonly SelfEditOperationIntent[];
}

export interface SelfEditGateReceipt {
  readonly receiptId: string; readonly commandDigest: string; readonly exitCode: number;
  readonly durationMs: number; readonly errorCount: number;
}
export interface SelfEditGatePolicy {
  readonly authorize: (command: SelfEditCommandScope) => Promise<void>;
  readonly errorCount: (screenedOutput: string) => number;
}
export interface SelfEditCredentialPort {
  safe(text: string): boolean;
  use<T>(names: readonly string[], action: (environment: Readonly<Record<string, string>>) => Promise<T>): Promise<T>;
}

export { SelfEditRunRole } from "@agent-harness/core";

function ownCommand(command: SelfEditCommandScope): SelfEditCommandScope {
  return Object.freeze({ purpose: command.purpose, argv: Object.freeze([...command.argv]), timeoutMs: command.timeoutMs });
}
function implicitDotenv(rootPath: string): boolean {
  return readdirSync(rootPath).some(name => /^\.env(?:$|\.(?:local|development|production|test)(?:\.|$))/.test(process.platform === "win32" ? name.toLowerCase() : name));
}

export interface SelfEditCandidatePlugin {
  readonly id: string;
  readonly module: string;
  readonly options: Readonly<Record<string, unknown>>;
}
export type SelfEditCandidatePlugins = (storagePath: string) => readonly SelfEditCandidatePlugin[];

/** Resolves the host-injected candidate plugin rows for an isolated self-edit child runtime. */
export function requireSelfEditCandidatePlugins(source: { readonly selfEditCandidatePlugins?: SelfEditCandidatePlugins | undefined }): SelfEditCandidatePlugins {
  if (source.selfEditCandidatePlugins === undefined) throw new Error("The host runtime did not inject self-edit candidate plugin configuration");
  return source.selfEditCandidatePlugins;
}

export interface SelfEditExecutionOptions {
  readonly jobId: string;
  readonly attempt: number;
  readonly owner: SelfEditProcessIdentity;
  readonly receipt: Pick<SelfEditPreparationReceipt, "rootPath" | "execution">;
  readonly role: SelfEditRunRole;
  readonly commands: readonly SelfEditCommandScope[];
  readonly candidatePlugins?: SelfEditCandidatePlugins | undefined;
  readonly credentials: SelfEditCredentialPort;
  readonly credentialNames: Readonly<Record<string, readonly string[]>>;
  readonly signal: AbortSignal;
  readonly validate: () => Promise<void>;
  readonly quarantine: () => void;
}

export class SelfEditExecution implements IAiToolRuntime {
  private readonly options: SelfEditExecutionOptions;
  private readonly files;
  private childSessionId: string | null = null;
  private active = 0;
  private processExitUnknown = false;
  private readonly receipts: SelfEditOperationReceipt[] = [];
  private readonly intents: SelfEditOperationIntent[] = [];
  private readonly pending = new Set<Promise<unknown>>();
  private readonly pluginsPath: string;
  private readonly pluginsText: string;

  constructor(options: SelfEditExecutionOptions) {
    this.options = Object.freeze({ ...options, owner: Object.freeze({ ...options.owner }),
      commands: Object.freeze(options.commands.map(ownCommand)),
      credentialNames: Object.freeze(Object.fromEntries(Object.entries(options.credentialNames).map(([name, names]) => [name, Object.freeze([...names])]))),
      receipt: Object.freeze({ rootPath: options.receipt.rootPath, execution: Object.freeze({ ...options.receipt.execution, bunArgs: Object.freeze([...options.receipt.execution.bunArgs]) as readonly ["--no-env-file"], allowedHostEnvironmentNames: Object.freeze([...options.receipt.execution.allowedHostEnvironmentNames]) }) }),
    });
    options = this.options;
    if (options.receipt.execution.network !== SelfEditExecutionMode.TrustedSameUser) throw new Error("An enforced-loopback boundary is unavailable");
    const execution = options.receipt.execution;
    if (execution.inheritEnvironment !== false || execution.dotenvLoaders !== "disabled" || execution.provider !== "fake" || execution.bunArgs.length !== 1 || execution.bunArgs[0] !== "--no-env-file" || execution.allowedHostEnvironmentNames.some(name => !["PATH", "SystemRoot", "TEMP", "TMP"].includes(name)) || resolve(execution.storagePath) !== resolve(dirname(options.receipt.rootPath), "storage", "candidate.db")) throw new Error("Execution manifest violates trusted isolation inputs");
    noLinks(options.receipt.rootPath);
    if (options.role === SelfEditRunRole.Builder && implicitDotenv(options.receipt.rootPath)) throw new Error("Implicit dotenv input must be removed before child launch");
    this.files = builtinTools(options.receipt.rootPath, { tools: [BuiltinTool.FileRead, BuiltinTool.FileWrite, BuiltinTool.Bash] });
    this.pluginsPath = join(dirname(options.receipt.execution.storagePath), "candidate-plugins.json");
    if (options.role === SelfEditRunRole.Reviewer) {
      this.pluginsText = "";
      return;
    }
    if (options.candidatePlugins === undefined) throw new Error("The host runtime did not inject self-edit candidate plugin configuration");
    this.pluginsText = JSON.stringify({ plugins: options.candidatePlugins(options.receipt.execution.storagePath) });
    if (existsSync(this.pluginsPath)) { noLinks(this.pluginsPath); if (readFileSync(this.pluginsPath, "utf8") !== this.pluginsText) throw new Error("Candidate configuration changed"); }
    else writeFileSync(this.pluginsPath, this.pluginsText, { flag: "wx", mode: 0o600 });
  }

  bind(sessionId: string): void {
    if (this.childSessionId !== null) throw new Error("Execution is already child bound");
    this.childSessionId = sessionId;
  }
  get consumersStopped(): boolean { return this.active === 0 && !this.processExitUnknown; }
  get operationReceipts(): readonly SelfEditOperationReceipt[] { return this.receipts.map(receipt => Object.freeze({ ...receipt })); }
  get operationIntents(): readonly SelfEditOperationIntent[] { return this.intents.map(intent => Object.freeze({ ...intent, owner: Object.freeze({ ...intent.owner }) })); }
  async tools(enabled: AiToolList): Promise<AiToolSpec[]> {
    await this.options.validate();
    const tools = await this.files.tools(enabled);
    return this.options.role === SelfEditRunRole.Reviewer ? tools.filter(spec => spec.tool.name === BuiltinTool.FileRead) : tools;
  }
  invoke(call: AiToolInvocation): Promise<AiToolOutcome> {
    const operation = this.invokeOwned(call);
    this.pending.add(operation);
    return operation.finally(() => this.pending.delete(operation));
  }
  private async invokeOwned(call: AiToolInvocation): Promise<AiToolOutcome> {
    try {
      await this.options.validate();
      if (this.options.signal.aborted || this.childSessionId === null || call.conversationId !== this.childSessionId.replaceAll("-", "") || (!call.enabled.every && !call.enabled.names.has(call.tool))) throw new Error("Stale or foreign child operation");
      if (this.options.role === SelfEditRunRole.Reviewer && call.tool !== BuiltinTool.FileRead) throw new Error("Reviewer is read only");
      if (call.tool === BuiltinTool.Bash) return await this.command(call);
      if (![BuiltinTool.FileRead, BuiltinTool.FileWrite].some(name => name === call.tool)) throw new Error("Tool is outside the job scope");
      const path = resolve(this.options.receipt.rootPath, String(call.input["path"] ?? ""));
      const rel = relative(this.options.receipt.rootPath, path).replaceAll("\\", "/");
      if (rel.split("/").some(name => name.toLowerCase() === ".git" || holdsSecrets(name))) return aiToolFailedWith(AiToolErrorKind.Denied, AiErrorCode.SelfEditConflict, "Protected metadata and credential paths are outside the scoped file tools");
      const result = await this.files.invoke(call);
      await this.options.validate();
      if (!this.options.credentials.safe(JSON.stringify(result))) { this.options.quarantine(); throw new Error("Sensitive output quarantined"); }
      return result;
    } catch { return aiToolFailedWith(AiToolErrorKind.Denied, AiErrorCode.SelfEditConflict, "The scoped operation was refused or quarantined"); }
  }

  private async command(call: AiToolInvocation): Promise<AiToolOutcome> {
    const command = this.options.commands.find(one => one.argv.join(" ") === call.input["command"]);
    if (!command || (call.input["workdir"] !== undefined && resolve(String(call.input["workdir"])) !== resolve(this.options.receipt.rootPath)) || call.input["env"] !== undefined) throw new Error("Command is outside the authorized scope");
    const result = await this.runCommand(command, call.signal);
    return aiToolCompleted(`[exit ${result.receipt.exitCode}]\n${result.output}`);
  }

  runGate(command: SelfEditCommandScope, policy: SelfEditGatePolicy): Promise<SelfEditGateReceipt> {
    const operation = this.gate(command, policy);
    this.pending.add(operation);
    return operation.finally(() => this.pending.delete(operation));
  }
  private async gate(command: SelfEditCommandScope, policy: SelfEditGatePolicy): Promise<SelfEditGateReceipt> {
    command = ownCommand(command);
    const commandDigest = selfEditCommandDigest(command);
    if (this.options.role !== SelfEditRunRole.Builder || this.childSessionId === null || command.purpose !== SelfEditCommandPurpose.Gate || !this.options.commands.some(one => selfEditCommandDigest(one) === commandDigest)) throw new Error("Gate is outside immutable command scope");
    await this.options.validate();
    await policy.authorize(command);
    if (this.options.signal.aborted) throw new Error("Gate cancelled");
    const result = await this.runCommand(command);
    const errorCount = policy.errorCount(result.output);
    if (!Number.isSafeInteger(errorCount) || errorCount < 0) throw new Error("Screened log review refused");
    const receipt: SelfEditGateReceipt = { receiptId: result.receipt.operationId, commandDigest, exitCode: result.receipt.exitCode, durationMs: result.receipt.durationMs, errorCount };
    const file = openSync(join(dirname(this.options.receipt.execution.storagePath), "operations", `${receipt.receiptId}.command.json`), "wx", 0o600);
    try { writeFileSync(file, JSON.stringify(receipt)); fsyncSync(file); } finally { closeSync(file); }
    return receipt;
  }

  private async runCommand(command: SelfEditCommandScope, signal?: AbortSignal): Promise<{ output: string; receipt: SelfEditOperationReceipt }> {
    await this.options.validate();
    if (this.options.signal.aborted || this.childSessionId === null) throw new Error("Execution is unbound or cancelled");
    const [executable, ...args] = command.argv;
    const bun = executable === "bun" || executable === process.execPath;
    const git = executable === "git";
    if (!bun && !git) throw new Error("No trusted launcher for this executable");
    if (args.some(arg => /^(?:--env-file|--cwd|--plugins|--git-dir|--work-tree)(?:=|$)/.test(arg) || arg === "-C")) throw new Error("Command overrides an isolated input");
    if (git && !["add", "commit", "status", "diff", "log", "show", "rev-parse"].includes(args[0] ?? "")) throw new Error("Git command is outside the candidate scope");
    noLinks(this.pluginsPath);
    if (readFileSync(this.pluginsPath, "utf8") !== this.pluginsText) throw new Error("Candidate configuration changed");
    if (implicitDotenv(this.options.receipt.rootPath)) throw new Error("Implicit dotenv input reappeared");
    const environment: Record<string, string> = {};
    for (const name of this.options.receipt.execution.allowedHostEnvironmentNames) { const value = process.env[name]; if (value !== undefined) environment[name] = value; }
    Object.assign(environment, { AGENT_HARNESS_STORAGE_URL: `libsql:${this.options.receipt.execution.storagePath}`, AGENT_HARNESS_PLUGINS: this.pluginsPath, AGENT_HARNESS_PROVIDER: "fake", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null", GIT_TERMINAL_PROMPT: "0" });
    return this.options.credentials.use(this.options.credentialNames[command.argv.join(" ")] ?? [], async credentials => {
      this.active++;
      try {
        const argv = bun ? ["--no-env-file", ...args] : ["-c", `core.hooksPath=${process.platform === "win32" ? "NUL" : "/dev/null"}`, "-c", "core.fsmonitor=false", ...args];
        const output = await this.spawn(bun ? process.execPath : "git", argv, { ...environment, ...credentials }, command.timeoutMs, signal);
        await this.options.validate();
        return output;
      } finally { this.active--; }
    });
  }

  private async spawn(executable: string, args: readonly string[], environment: Record<string, string>, timeoutMs: number, signal?: AbortSignal): Promise<{ output: string; receipt: SelfEditOperationReceipt }> {
    const actual = executable === process.execPath ? executable : Bun.which(executable, { PATH: process.env["PATH"] ?? "" });
    if (!actual) throw new Error("Trusted candidate executable is unavailable");
    const operationId = newId(), folder = join(dirname(this.options.receipt.execution.storagePath), "operations");
    mkdirSync(folder, { recursive: true, mode: 0o700 }); noLinks(folder);
    const intent: SelfEditOperationIntent = { operationId, jobName: `Local\\selfedit-${operationId}`, jobId: this.options.jobId, attempt: this.options.attempt, sessionId: this.childSessionId!, owner: this.options.owner };
    const intentFile = openSync(join(folder, `${operationId}.intent.json`), "wx", 0o600);
    try { writeFileSync(intentFile, JSON.stringify(intent)); fsyncSync(intentFile); } finally { closeSync(intentFile); }
    this.intents.push(intent);
    const controller = new AbortController(); const abort = () => controller.abort();
    const signals = [signal, this.options.signal].filter((one): one is AbortSignal => one !== undefined);
    for (const one of signals) { one.addEventListener("abort", abort, { once: true }); if (one.aborted) abort(); }
    let output = Buffer.alloc(0), receipt: SelfEditOperationReceipt | undefined;
    try {
      receipt = await runSelfEditOwnedProcess({ owner: this.options.owner, jobId: this.options.jobId, attempt: this.options.attempt, sessionId: this.childSessionId!, operationId, executable: actual, arguments: args, cwd: this.options.receipt.rootPath, environment, timeoutMs, receiptPath: join(folder, `${operationId}.json`), signal: controller.signal,
        receive: chunk => {
          if (controller.signal.aborted) return;
          if (output.length + chunk.length > 1024 * 1024) { controller.abort(); return; }
          output = Buffer.concat([output, chunk]);
          if (!this.options.credentials.safe(output.toString("utf8"))) { this.options.quarantine(); controller.abort(); }
        },
      });
      this.receipts.push(receipt);
      if (controller.signal.aborted || receipt.timedOut) throw new Error("Candidate process stopped or quarantined");
      return { output: output.toString("utf8"), receipt };
    } finally {
      if (!receipt) this.processExitUnknown = true;
      for (const one of signals) one.removeEventListener("abort", abort);
    }
  }
  async aclose(): Promise<void> { await Promise.allSettled([...this.pending]); await this.files.aclose(); }
}
