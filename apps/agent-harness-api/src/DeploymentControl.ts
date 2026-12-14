/** Private stdin control owned by the native launcher. No public method can invoke these commands. */
import { z } from "zod";
import { AiCallerSchema, AiErrorCode, withTimeout } from "@agent-harness/core";
import type { IHost } from "@agent-harness/host";
import type { ApiServer } from "./Server";
import type { DeploymentAdmission } from "./DeploymentAdmission";
import type { StorageWitness } from "./PreflightContract";
import { buildId } from "./Version";

export const DEPLOYMENT_CONTROL_EVENT = "deployment_control";
export const DeploymentControlKind = { Observe: "observe", Freeze: "freeze", Probe: "probe", Ack: "ack", Release: "release" } as const;
const id = z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/);
const base = z.object({ request_id: id, receipt_id: id, generation: z.number().int().positive().safe(), deadline: z.number().int().positive().safe() });
export const deploymentControlRequestSchema = z.discriminatedUnion("kind", [
  base.extend({ kind: z.literal(DeploymentControlKind.Observe) }).strict(),
  base.extend({ kind: z.literal(DeploymentControlKind.Freeze), caller: AiCallerSchema, artifact_digest: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
  base.extend({ kind: z.literal(DeploymentControlKind.Probe), caller: AiCallerSchema, session_id: id, cursor: z.number().int().nonnegative().safe() }).strict(),
  base.extend({ kind: z.literal(DeploymentControlKind.Ack), session_id: id, cursor: z.number().int().nonnegative().safe() }).strict(),
  base.extend({ kind: z.literal(DeploymentControlKind.Release) }).strict(),
]);
export type DeploymentControlRequest = z.infer<typeof deploymentControlRequestSchema>;
const observation = z.object({ phase: z.enum(["probation", "opening", "open", "frozen"]), accepted_user_writes: z.boolean(), verification: z.enum(["pending", "proved", "acknowledged", "unmanaged"]), worker_id: id, build_id: z.string().min(1).max(128) }).strict();
const proof = z.object({ generation: z.number().int().positive().safe(), session_id: id, cursor: z.number().int().nonnegative().safe() }).strict();
const replyBase = z.object({ event: z.literal(DEPLOYMENT_CONTROL_EVENT), request_id: id, receipt_id: id, generation: z.number().int().positive().safe() });
export const deploymentControlReplySchema = z.union([
  replyBase.extend({ ok: z.literal(false), code: z.enum(["refused", "expired", "failed"]) }).strict(),
  replyBase.extend({ ok: z.literal(true), kind: z.literal(DeploymentControlKind.Observe), data: observation }).strict(),
  replyBase.extend({ ok: z.literal(true), kind: z.literal(DeploymentControlKind.Freeze), data: z.object({ worker_id: id, witness: z.object({ event_seq: z.number().int().nonnegative().safe(), event_id: id, schema_version: z.number().int().nonnegative().safe() }).strict() }).strict() }).strict(),
  replyBase.extend({ ok: z.literal(true), kind: z.enum([DeploymentControlKind.Probe, DeploymentControlKind.Ack]), data: proof }).strict(),
  replyBase.extend({ ok: z.literal(true), kind: z.literal(DeploymentControlKind.Release), data: z.object({ phase: z.literal("open"), accepted_user_writes: z.literal(true) }).strict() }).strict(),
]);
export type DeploymentControlReply = z.infer<typeof deploymentControlReplySchema>;
export function createDeploymentControl(host: IHost, server: ApiServer, admission: DeploymentAdmission, witness: () => StorageWitness): (request: DeploymentControlRequest) => Promise<DeploymentControlReply> {
  const requests = new Map<string, { encoded: string; reply: Promise<DeploymentControlReply> }>();
  return async (input) => {
    const request = deploymentControlRequestSchema.parse(input);
    const header = { event: DEPLOYMENT_CONTROL_EVENT, request_id: request.request_id, receipt_id: request.receipt_id, generation: request.generation } as const;
    const refused = (code: "refused" | "expired" | "failed"): DeploymentControlReply => ({ ...header, ok: false, code });
    const encoded = JSON.stringify(request);
    const previous = requests.get(request.request_id);
    if (previous) return previous.encoded === encoded ? previous.reply : refused("refused");
    // Keep every accepted request until engine exit; never evict a mutating result then replay it.
    if (requests.size >= 64) return refused("refused");
    const reply = (async (): Promise<DeploymentControlReply> => {
      let releaseStarted = false;
      try {
        admission.assertReference(request.receipt_id, request.generation);
        const remaining = request.deadline - Date.now();
        if (remaining <= 0) return refused("expired");
        return await withTimeout(Math.min(remaining, 30000) / 1000, async (): Promise<DeploymentControlReply> => {
          switch (request.kind) {
            case DeploymentControlKind.Observe:
              return { ...header, ok: true, kind: request.kind, data: { phase: admission.phase, accepted_user_writes: admission.acceptedUserWrites, verification: admission.verification, worker_id: host.worker, build_id: buildId() } };
            case DeploymentControlKind.Freeze: {
              await server.freezeDeployment(Math.min(remaining, 30000));
              const drained = await host.hostDrain({ caller: request.caller, timeoutSeconds: Math.min(30, Math.max(0, remaining / 1000)), cancelAfterTimeout: true, restart: true, pendingSwap: request.artifact_digest });
              if (drained.turnsRunning > 0 || drained.errors.length > 0) return refused(AiErrorCode.Failed);
              const value = witness();
              return { ...header, ok: true, kind: request.kind, data: { worker_id: host.worker, witness: { event_seq: value.eventSeq, event_id: value.eventId, schema_version: value.schemaVersion } } };
            }
            case DeploymentControlKind.Probe: {
              const value = await server.probeDeployment(request.receipt_id, { caller: request.caller, sessionId: request.session_id, cursor: request.cursor, generation: request.generation });
              return { ...header, ok: true, kind: request.kind, data: { generation: value.generation, session_id: value.sessionId, cursor: value.cursor } };
            }
            case DeploymentControlKind.Ack: {
              const value = server.acknowledgeDeployment(request.receipt_id, { generation: request.generation, sessionId: request.session_id, cursor: request.cursor });
              return { ...header, ok: true, kind: request.kind, data: { generation: value.generation, session_id: value.sessionId, cursor: value.cursor } };
            }
            case DeploymentControlKind.Release:
              releaseStarted = true;
              await server.releaseDeployment(request.receipt_id);
              return { ...header, ok: true, kind: request.kind, data: { phase: "open", accepted_user_writes: true } };
          }
        }, () => new Error("deployment_control_deadline"));
      } catch {
        // host.start may finish after a deadline. Its admission owner checks this frozen state
        // before opening, so a late completion cannot release writes after an unknown result.
        if (releaseStarted) admission.freeze();
        return refused(AiErrorCode.Failed);
      }
    })();
    requests.set(request.request_id, { encoded, reply });
    return reply;
  };
}
export function installDeploymentControl(control: ReturnType<typeof createDeploymentControl>, emit: (line: string) => void): () => void {
  let pending = "";
  const read = (bytes: Buffer) => {
    pending += bytes.toString("utf8");
    if (Buffer.byteLength(pending) > 16384) { pending = ""; return; }
    for (;;) {
      const end = pending.indexOf("\n"); if (end < 0) break;
      const line = pending.slice(0, end); pending = pending.slice(end + 1);
      try {
        const request = deploymentControlRequestSchema.parse(JSON.parse(line));
        void control(request).then((reply) => emit(JSON.stringify(deploymentControlReplySchema.parse(reply)))).catch(() => undefined);
      } catch { /* Invalid private frames never echo caller text, credentials or arbitrary diagnostics. */ }
    }
  };
  process.stdin.on("data", read); process.stdin.resume();
  return () => process.stdin.removeListener("data", read);
}
