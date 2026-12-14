import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { z } from "zod";
import { observeSelfEditOperation, runSelfEditOwnedProcess, selfEditProcessIdentity } from "@agent-harness/sessions/selfedit/Process";
import { NativePromotionFence, canonicalSelfEditPath } from "./Lock";
import { publishSwapFile, swapDigest } from "./SwapFiles";

const text = z.string().min(1).max(2048).regex(/^[^\x00-\x1f\x7f]+$/);
const operationSchema = z.strictObject({ operationId: z.string().uuid(), jobName: text, jobId: text, attempt: z.number().int().positive(), sessionId: text,
  owner: z.strictObject({ processId: z.number().int().positive(), creationTime: z.string().regex(/^[0-9]+$/) }) });
const scopeSchema = z.strictObject({ version: z.literal(1), leaseGeneration: z.number().int().positive(), sourceGeneration: z.number().int().positive(), leaseReceiptId: text,
  operation: operationSchema, executable: text, executableDigest: z.string().regex(/^[a-f0-9]{64}$/), argumentsDigest: z.string().regex(/^[a-f0-9]{64}$/), cwd: text });
const sealedSchema = z.strictObject({ scope: scopeSchema, sha256: z.string().regex(/^[a-f0-9]{64}$/) });
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** S6 worker custody reuses the same native process owner as child commands and source FF. */
export class SelfEditSwapIoProcess {
  private readonly root: string;
  private readonly owner = selfEditProcessIdentity();
  private readonly identity;
  private readonly environment: Readonly<Record<string, string>>;
  private chain: Promise<unknown> = Promise.resolve();
  constructor(private readonly fence: NativePromotionFence, private readonly sessionId: string, private readonly cwd: string, environment: Readonly<Record<string, string>>) {
    if (!(fence instanceof NativePromotionFence) || !sessionId.trim()) throw new Error("swap_io_custody_required");
    this.identity = Object.freeze({ ...fence.receipt });
    const directory = canonicalSelfEditPath(cwd), deployment = canonicalSelfEditPath(fence.receipt.deploymentRoot);
    const suffix = relative(deployment, directory);
    if (suffix === ".." || suffix.startsWith("..\\") || suffix.startsWith("../") || /^[A-Za-z]:|^[\\/]/.test(suffix)) throw new Error("swap_io_foreign_directory");
    this.cwd = directory;
    this.environment = Object.freeze({ ...environment });
    this.root = join(deployment, "io-effects"); mkdirSync(this.root, { recursive: true, mode: 0o700 }); canonicalSelfEditPath(this.root);
  }
  /** Checks every retained operation before allowing a new reader, writer or preflight. Unknown never means absent. */
  async assertStopped(): Promise<void> {
    await this.fence.assert(this.identity);
    if (this.fence.receipt.receiptId !== this.identity.receiptId) throw new Error("swap_io_fence_changed");
    const files = readdirSync(this.root);
    if (files.length > 4096) throw new Error("swap_io_history_requires_retention");
    for (const name of files.filter(name => name.endsWith(".scope.json"))) {
      const path = join(this.root, name); canonicalSelfEditPath(path);
      const saved = sealedSchema.parse(JSON.parse(readFileSync(path, "utf8")));
      if (hash(saved.scope) !== saved.sha256 || name !== `${saved.scope.operation.operationId}.scope.json` ||
        saved.scope.leaseGeneration > this.identity.generation || saved.scope.sourceGeneration > this.identity.sourceGeneration ||
        observeSelfEditOperation(saved.scope.operation, this.root).state !== "stopped") throw new Error("swap_io_prior_stop_unconfirmed");
    }
    // A crash between publishing native intent and its scope must not hide an uncertain consumer.
    for (const name of files.filter(name => name.endsWith(".intent.json"))) {
      const path = join(this.root, name); canonicalSelfEditPath(path);
      const intent = operationSchema.parse(JSON.parse(readFileSync(path, "utf8")));
      if (name !== `${intent.operationId}.intent.json` || (!existsSync(join(this.root, `${intent.operationId}.scope.json`)) && observeSelfEditOperation(intent, this.root).state !== "stopped")) throw new Error("swap_io_prior_stop_unconfirmed");
    }
  }
  /** A request file carries only private paths/witness metadata; child stdin remains NUL under native custody. */
  async requestFile(request: unknown): Promise<string> {
    await this.assertStopped();
    const path = join(this.root, `${randomUUID()}.request.json`);
    publishSwapFile(path, JSON.stringify(request)); await this.fence.pinFile(path); return path;
  }
  async pin(path: string, expectedDigest: string): Promise<void> {
    await this.assertStopped();
    const saved = canonicalSelfEditPath(path);
    await this.fence.pinFile(saved);
    if (swapDigest(saved) !== expectedDigest) throw new Error("swap_io_artifact_changed");
  }
  run(program: string, args: readonly string[], signal: AbortSignal, timeoutMs: number): Promise<{ exitCode: number; stdout: string }> {
    const executable = canonicalSelfEditPath(program), argumentsSnapshot = Object.freeze([...args]);
    const action = this.chain.then(() => this.execute(executable, argumentsSnapshot, signal, timeoutMs));
    this.chain = action.catch(() => undefined); return action;
  }
  private async execute(executable: string, argumentsSnapshot: readonly string[], signal: AbortSignal, timeoutMs: number): Promise<{ exitCode: number; stdout: string }> {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) throw new Error("swap_io_deadline_invalid");
    await this.assertStopped(); signal.throwIfAborted();
    const operationId = randomUUID(), r = this.identity;
    const operation = { operationId, jobName: `Local\\selfedit-${operationId}`, jobId: r.jobId, attempt: r.attempt, sessionId: this.sessionId, owner: this.owner };
    const scope = scopeSchema.parse({ version: 1, leaseGeneration: r.generation, sourceGeneration: r.sourceGeneration, leaseReceiptId: r.receiptId,
      operation, executable, executableDigest: swapDigest(executable), argumentsDigest: hash(argumentsSnapshot), cwd: this.cwd });
    const intent = join(this.root, `${operationId}.intent.json`), path = join(this.root, `${operationId}.scope.json`);
    publishSwapFile(intent, JSON.stringify(operation)); publishSwapFile(path, JSON.stringify({ scope, sha256: hash(scope) }));
    await this.fence.pinFile(intent); await this.fence.pinFile(path); await this.fence.pinFile(executable);
    const controller = new AbortController(); const abort = () => controller.abort();
    signal.addEventListener("abort", abort, { once: true }); if (signal.aborted) abort();
    const timer = setTimeout(abort, timeoutMs);
    let stdout = "", bytes = 0;
    try {
      const receipt = await runSelfEditOwnedProcess({ owner: this.owner, jobId: operation.jobId, attempt: operation.attempt, sessionId: this.sessionId, operationId,
        executable, arguments: argumentsSnapshot, cwd: this.cwd, environment: this.environment, timeoutMs, receiptPath: join(this.root, `${operationId}.json`), signal: controller.signal,
        receive: (chunk, stream) => { bytes += chunk.length; if (bytes > 65536) throw new Error("swap_io_output_refused"); if (stream === "stdout") stdout += chunk.toString("utf8"); } });
      if (receipt.timedOut || controller.signal.aborted || observeSelfEditOperation(operation, this.root).state !== "stopped") throw new Error("swap_io_stopped_or_unconfirmed");
      await this.assertStopped();
      return { exitCode: receipt.exitCode, stdout };
    } finally { clearTimeout(timer); signal.removeEventListener("abort", abort); }
  }
}
