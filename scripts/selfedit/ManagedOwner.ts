/** Private native owner client. Production registration/activation remains separately gated. */
import { createHash } from "node:crypto";
import { z } from "zod";
import { runSwapProcess } from "../SelfEditSwap";
import { deploymentControlReplySchema, deploymentControlRequestSchema } from "@agent-harness/api";
import type { DeploymentControlReply, DeploymentControlRequest } from "@agent-harness/api";
import type { SupervisorProcessIdentity } from "./SupervisorContract";

const processSchema = z.object({ pid: z.number().int().positive().safe(), createdAt: z.string().regex(/^[0-9]{1,24}$/) }).strict();
const leaseSchema = z.object({ sourceGeneration: z.number().int().positive().safe(), generation: z.number().int().positive().safe(), owner: processSchema }).strict();
export type ManagedOwnerLease = z.infer<typeof leaseSchema>;
export type ManagedEngineBirth = { generation: number; process: SupervisorProcessIdentity };
export type ManagedEngineObservation = (ManagedEngineBirth & { kind: "stopped" | "running" }) | { kind: "unknown" };
export type ManagedOwnerLaunch = { launchId: string; program: string; args: readonly string[]; workingDirectory: string; connectionRef: string; credentialRef: string; previousWorker?: string };
const hex = (value: string): string => Buffer.from(value, "utf8").toString("hex");
const key = (value: string): string => createHash("sha256").update(value).digest("hex");
const listening = z.object({ event: z.literal("listening"), port: z.number().int().min(1).max(65535), url: z.string().optional(), build_id: z.string().optional(), pid: z.number().optional() });
/** Tokens are resolved only into private stdin; never arguments, receipts, journal or errors. */
export class NativeManagedOwner {
  private lease: ManagedOwnerLease;
  constructor(private readonly options: { binary: string; pipeName: string; privateWorkingDirectory: string; lease: ManagedOwnerLease; credential: (reference: string) => Promise<string> }) {
    this.lease = leaseSchema.parse(options.lease);
    if (!/^[A-Za-z0-9-]{1,100}$/.test(options.pipeName)) throw new Error("managed_owner_reference_invalid");
  }
  get receipt(): ManagedOwnerLease { return structuredClone(this.lease); }
  async roots(signal: AbortSignal): Promise<{ sourceRoot: string; deploymentRoot: string; sourceFileId: string; deploymentFileId: string }> {
    const reply = (await this.request(["ROOTS"], signal)).split(" ");
    if (reply.length !== 5 || reply[0] !== "ROOTS" || !reply.slice(3).every((part) => /^[a-f0-9]{48}$/.test(part))) throw new Error("managed_owner_roots_unknown");
    const decode = (part: string) => Buffer.from(part, "hex").toString("utf8").replace(/^\\\\\?\\/, "");
    return { sourceRoot: decode(reply[1]!), deploymentRoot: decode(reply[2]!), sourceFileId: reply[3]!, deploymentFileId: reply[4]! };
  }
  private async request(command: readonly string[], signal: AbortSignal, timeoutMs = 10000): Promise<string> {
    const lease = this.lease;
    const frame = ["OWNER1", String(lease.sourceGeneration), String(lease.generation), String(timeoutMs), ...command].join("\t");
    if (frame.length > 30000 || frame.includes("\n") || frame.includes("\r")) throw new Error("managed_owner_frame_refused");
    const result = await runSwapProcess({ program: this.options.binary, args: ["--owner-request", this.options.pipeName, String(lease.owner.pid), lease.owner.createdAt, String(timeoutMs)], workingDirectory: this.options.privateWorkingDirectory, env: {}, input: frame, signal, timeoutMs: timeoutMs + 1000 });
    if (result.exitCode !== 0 || result.stdout.trim() === "REFUSED") throw new Error("managed_owner_request_refused");
    return result.stdout.trim();
  }
  async assert(signal: AbortSignal): Promise<void> {
    const expected = `LEASE ${this.lease.owner.pid} ${this.lease.owner.createdAt} ${this.lease.sourceGeneration} ${this.lease.generation}`;
    if (await this.request(["ASSERT"], signal) !== expected) throw new Error("managed_owner_lease_stale");
  }
  async beginJob(jobId: string, attempt: number, deploymentId: string, signal: AbortSignal): Promise<ManagedOwnerLease> {
    return this.jobGeneration("BEGIN", jobId, attempt, deploymentId, signal);
  }
  /** Reconcile a lost BEGIN reply by reading its sealed result; never increments either counter. */
  async queryJob(jobId: string, attempt: number, deploymentId: string, signal: AbortSignal): Promise<ManagedOwnerLease> {
    return this.jobGeneration("BEGIN_RESULT", jobId, attempt, deploymentId, signal);
  }
  private async jobGeneration(command: "BEGIN" | "BEGIN_RESULT", jobId: string, attempt: number, deploymentId: string, signal: AbortSignal): Promise<ManagedOwnerLease> {
    if (!Number.isSafeInteger(attempt) || attempt < 1) throw new Error("managed_owner_job_invalid");
    const reply = (await this.request([command, key(jobId), String(attempt), key(deploymentId)], signal)).split(" ");
    if (reply.length !== 5 || reply[0] !== "LEASE" || Number(reply[1]) !== this.lease.owner.pid || reply[2] !== this.lease.owner.createdAt) throw new Error("managed_owner_begin_unknown");
    this.lease = leaseSchema.parse({ owner: this.lease.owner, sourceGeneration: Number(reply[3]), generation: Number(reply[4]) });
    return this.receipt;
  }
  async pin(path: string, signal: AbortSignal): Promise<void> { if (await this.request(["PIN", hex(path)], signal) !== "PINNED") throw new Error("managed_owner_pin_unknown"); }
  async launch(spec: ManagedOwnerLaunch, signal: AbortSignal): Promise<ManagedEngineBirth & { port: number }> {
    const token = await this.options.credential(spec.credentialRef);
    signal.throwIfAborted();
    return this.started(await this.request(["LAUNCH", key(spec.launchId), hex(spec.program), hex(spec.workingDirectory), hex(spec.connectionRef), hex(token), hex(spec.previousWorker ?? ""), String(spec.args.length), ...spec.args.map(hex)], signal));
  }
  async queryLaunch(launchId: string, signal: AbortSignal): Promise<ManagedEngineBirth & { port: number }> {
    return this.started(await this.request(["LISTEN", key(launchId)], signal));
  }
  private started(frame: string): ManagedEngineBirth & { port: number } {
    const reply = frame.split(" ");
    if (reply.length !== 5 || reply[0] !== "STARTED") throw new Error("managed_owner_launch_unknown");
    try { const metadata = listening.parse(JSON.parse(Buffer.from(reply[4]!, "hex").toString("utf8"))); return { ...this.birth(reply), port: metadata.port }; }
    catch { throw new Error("managed_owner_launch_unknown"); }
  }
  private birth(reply: string[]): ManagedEngineBirth {
    const generation = z.number().int().positive().safe().parse(Number(reply[1]));
    return { generation, process: processSchema.parse({ pid: Number(reply[2]), createdAt: reply[3] }) };
  }
  async observe(launchId: string, signal: AbortSignal): Promise<ManagedEngineObservation> {
    const reply = (await this.request(["OBSERVE", key(launchId)], signal)).split(" ");
    if (reply[0] === "UNKNOWN") return { kind: "unknown" };
    if ((reply[0] !== "RUNNING" || reply.length !== 5) && (reply[0] !== "STOPPED" || reply.length !== 4)) throw new Error("managed_owner_observation_unknown");
    return { kind: reply[0] === "RUNNING" ? "running" : "stopped", ...this.birth(reply) };
  }
  async stop(launchId: string, expected: SupervisorProcessIdentity, signal: AbortSignal): Promise<void> {
    const birth = processSchema.parse(expected);
    const reply = (await this.request(["STOP", key(launchId), String(birth.pid), birth.createdAt], signal)).split(" ");
    if (reply.length !== 4 || reply[0] !== "STOPPED" || reply[2] !== String(birth.pid) || reply[3] !== birth.createdAt) throw new Error("managed_owner_stop_unknown");
  }
  async control(launchId: string, input: DeploymentControlRequest, signal: AbortSignal): Promise<DeploymentControlReply> {
    const request = deploymentControlRequestSchema.parse(input);
    const reply = await this.request(["CONTROL", key(launchId), request.request_id, hex(JSON.stringify(request))], signal, Math.min(30000, Math.max(1, request.deadline - Date.now())));
    if (!reply.startsWith("CONTROL ")) throw new Error("managed_owner_control_unknown");
    try {
      const result = deploymentControlReplySchema.parse(JSON.parse(Buffer.from(reply.slice(8), "hex").toString("utf8")));
      if (result.request_id !== request.request_id || result.receipt_id !== request.receipt_id || result.generation !== request.generation || (result.ok && result.kind !== request.kind)) throw new Error();
      return result;
    } catch { throw new Error("managed_owner_control_unknown"); }
  }
  async shutdown(signal: AbortSignal): Promise<void> { if (await this.request(["SHUTDOWN"], signal) !== "CLOSED") throw new Error("managed_owner_shutdown_unknown"); }
}
