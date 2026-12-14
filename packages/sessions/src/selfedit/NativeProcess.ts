/// <reference path="./SecretFilesAssets.d.ts" />
import { spawn, spawnSync } from "node:child_process";
import { selfEditWindowsTools } from "./Windows";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { noLinks, trustedSecretFiles } from "./SecretFiles";
import nativeScript from "./NativeProcess.ps1" with { type: "text" };

export interface SelfEditOperationReceipt {
  readonly jobId: string; readonly attempt: number; readonly sessionId: string;
  readonly operationId: string; readonly jobName: string; readonly processId: number;
  readonly creationTime: string; readonly exitCode: number; readonly activeProcesses: 0; readonly timedOut: boolean; readonly durationMs: number;
}
export interface SelfEditOwnedProcessInput {
  readonly owner: SelfEditProcessIdentity;
  readonly jobId: string; readonly attempt: number; readonly sessionId: string;
  readonly operationId: string; readonly executable: string; readonly arguments: readonly string[];
  readonly cwd: string; readonly environment: Readonly<Record<string, string>>; readonly timeoutMs: number;
  readonly receiptPath: string; readonly signal: AbortSignal;
  readonly receive: (chunk: Buffer, stream: "stdout" | "stderr") => void;
}
export interface SelfEditProcessIdentity { readonly processId: number; readonly creationTime: string }
export interface SelfEditOperationIntent {
  readonly operationId: string; readonly jobName: string; readonly jobId: string; readonly attempt: number;
  readonly sessionId: string; readonly owner: SelfEditProcessIdentity;
}

export type SelfEditOperationObservation =
  | { readonly state: "stopped"; readonly evidence: "completion" | "exited_owner_empty_job" }
  | { readonly state: "unconfirmed" };

/** Read-only recovery proof. A missing completion alone never establishes stopped consumers. */
export function observeSelfEditOperation(intent: SelfEditOperationIntent, directory: string): SelfEditOperationObservation {
  const unconfirmed = { state: "unconfirmed" } as const;
  try {
    if (process.platform !== "win32" || !/^[a-zA-Z0-9-]{1,128}$/.test(intent.operationId) || intent.jobName !== `Local\\selfedit-${intent.operationId}` || !Number.isSafeInteger(intent.owner.processId) || intent.owner.processId < 1 || !/^\d+$/.test(intent.owner.creationTime)) return unconfirmed;
    const intentPath = join(directory, `${intent.operationId}.intent.json`);
    noLinks(intentPath);
    const persisted = JSON.parse(readFileSync(intentPath, "utf8")) as SelfEditOperationIntent;
    if (persisted.operationId !== intent.operationId || persisted.jobName !== intent.jobName || persisted.jobId !== intent.jobId || persisted.attempt !== intent.attempt || persisted.sessionId !== intent.sessionId || persisted.owner?.processId !== intent.owner.processId || persisted.owner?.creationTime !== intent.owner.creationTime) return unconfirmed;
    const receiptPath = join(directory, `${intent.operationId}.json`);
    if (existsSync(receiptPath)) {
      noLinks(receiptPath);
      const receipt = JSON.parse(readFileSync(receiptPath, "utf8")) as SelfEditOperationReceipt;
      if (receipt.operationId !== intent.operationId || receipt.jobName !== intent.jobName || receipt.jobId !== intent.jobId || receipt.attempt !== intent.attempt || receipt.sessionId !== intent.sessionId || receipt.activeProcesses !== 0 || !Number.isSafeInteger(receipt.processId) || !/^\d+$/.test(receipt.creationTime) || !Number.isSafeInteger(receipt.exitCode) || typeof receipt.timedOut !== "boolean" || !Number.isSafeInteger(receipt.durationMs) || receipt.durationMs < 0) return unconfirmed;
      return { state: "stopped", evidence: "completion" };
    }
    const tools = selfEditWindowsTools(directory);
    const query = spawnSync(tools.executable, ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(nativeScript, "utf16le").toString("base64")], { env: tools.environment, windowsHide: true, timeout: 20_000, encoding: "utf8", maxBuffer: 64 * 1024, input: `${JSON.stringify({ mode: "query", jobName: intent.jobName, ownerProcessId: intent.owner.processId, ownerCreationTime: intent.owner.creationTime })}\n` });
    if (query.status !== 0 || query.error) return unconfirmed;
    const observation = JSON.parse(query.stdout) as { owner: string; activeProcesses: number };
    return observation.owner === "exited" && (observation.activeProcesses === 0 || observation.activeProcesses === -1) ? { state: "stopped", evidence: "exited_owner_empty_job" } : unconfirmed;
  } catch { return unconfirmed; }
}

/** Real Windows descendant ownership, independent of the trusted-same-user filesystem/network policy. */
export async function runSelfEditOwnedProcess(input: SelfEditOwnedProcessInput): Promise<SelfEditOperationReceipt> {
  input = { ...input, owner: { ...input.owner }, arguments: [...input.arguments], environment: { ...input.environment } };
  if (process.platform !== "win32") throw new Error("Native descendant ownership is unavailable on this platform");
  if (input.owner.processId !== process.pid || !/^\d+$/.test(input.owner.creationTime)) throw new Error("Operation owner identity differs from this process");
  noLinks(dirname(input.receiptPath));
  await trustedSecretFiles.restrictDirectory(dirname(input.receiptPath));
  const command = Buffer.from(nativeScript, "utf16le").toString("base64");
  return new Promise((done, fail) => {
    const tools = selfEditWindowsTools(dirname(input.receiptPath));
    const child = spawn(tools.executable, ["-NoProfile", "-NonInteractive", "-EncodedCommand", command], { env: tools.environment, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    const jobName = `Local\\selfedit-${input.operationId}`;
    let outputRefused = false;
    child.stdin.on("error", () => undefined);
    const cancel = () => { child.stdin.write("cancel\n"); };
    const timer = setTimeout(() => child.kill(), input.timeoutMs + 15_000);
    input.signal.addEventListener("abort", cancel, { once: true });
    const receive = (chunk: Buffer, stream: "stdout" | "stderr") => { try { input.receive(chunk, stream); } catch { outputRefused = true; cancel(); } };
    child.stdout.on("data", (chunk: Buffer) => receive(chunk, "stdout")); child.stderr.on("data", (chunk: Buffer) => receive(chunk, "stderr"));
    // Values cross only this private anonymous pipe after compilation; they are never persisted or logged.
    child.stdin.write(`${JSON.stringify({ executable: input.executable, arguments: input.arguments, cwd: input.cwd, environmentNames: Object.keys(input.environment), environmentValues: input.environment, timeoutMs: input.timeoutMs, operationId: input.operationId, jobName, receiptPath: input.receiptPath, jobId: input.jobId, attempt: input.attempt, sessionId: input.sessionId, ownerProcessId: input.owner.processId, ownerCreationTime: input.owner.creationTime })}\n`);
    if (input.signal.aborted) cancel();
    const close = () => { clearTimeout(timer); input.signal.removeEventListener("abort", cancel); };
    child.once("error", () => { close(); fail(new Error("Native operation owner unavailable")); });
    child.once("close", code => {
      close();
      if (code !== 0) { fail(new Error("Native consumer stop proof unavailable")); return; }
      try {
        const receipt = JSON.parse(readFileSync(input.receiptPath, "utf8")) as SelfEditOperationReceipt;
        if (receipt.operationId !== input.operationId || receipt.jobName !== jobName || receipt.jobId !== input.jobId || receipt.attempt !== input.attempt || receipt.sessionId !== input.sessionId || !Number.isSafeInteger(receipt.processId) || !/^\d+$/.test(receipt.creationTime) || receipt.activeProcesses !== 0 || !Number.isSafeInteger(receipt.exitCode) || typeof receipt.timedOut !== "boolean" || !Number.isSafeInteger(receipt.durationMs) || receipt.durationMs < 0) throw new Error("invalid receipt");
        if (outputRefused) throw new Error("output owner refused");
        done(receipt);
      } catch { fail(new Error("Native consumer stop receipt refused")); }
    });
  });
}
