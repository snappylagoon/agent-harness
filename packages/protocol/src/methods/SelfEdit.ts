import { z } from "zod";
import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { Id, Timestamp } from "../wire/Primitives";
const text = z.string().trim().min(1).max(2048).regex(/^[^\x00-\x1f\x7f]+$/);
export const SelfEditExecutionMode = { TrustedSameUser: "trusted_same_user", EnforcedLoopback: "enforced_loopback" } as const;
export type SelfEditExecutionMode = (typeof SelfEditExecutionMode)[keyof typeof SelfEditExecutionMode];
export const SelfEditCommandPurpose = { Candidate: "candidate", Gate: "gate" } as const;
export type SelfEditCommandPurpose = (typeof SelfEditCommandPurpose)[keyof typeof SelfEditCommandPurpose];
const argument = z.string().max(2048).regex(/^[^\x00-\x1f\x7f]*$/);
const authorization = z.strictObject({ worktree: z.literal(true), env_copy: z.boolean(), local_merge: z.boolean(), restart: z.boolean(),
  execution_mode: z.enum(SelfEditExecutionMode),
  commands: z.array(z.strictObject({ purpose: z.enum(SelfEditCommandPurpose), argv: z.array(argument).min(1).max(64).refine(argv => argv[0]!.trim().length > 0), timeout_ms: z.number().int().min(1).max(600000) })).min(1).max(16).refine(commands => commands.some(command => command.purpose === SelfEditCommandPurpose.Gate)),
});
export const SelfEditCreate = z.strictObject({
  request_id: text.max(128), session_id: text.max(128), issue_id: text.max(128).nullable().default(null),
  target: z.strictObject({ repo_identity: text, base_checkout: text, base_ref: text,
    captured_base_sha: z.string().regex(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/), deployment_id: text.max(128), deployed_build_id: text.max(128) }),
  authorization, deadline: Timestamp,
});
export const SelfEditStatus = z.strictObject({
  job_id: Id, request_id: Id, session_id: Id, issue_id: Id.nullable(), phase: z.string(),
  attempt: z.number().int().min(1), revision: z.number().int().min(0), deadline: Timestamp, authorization: authorization.omit({ commands: true }), source_merged: z.boolean().nullable(),
});
const command = z.strictObject({ job_id: Id, command_id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/), expected_revision: z.number().int().min(0) });
export const selfEdit = methodsOf([
  defineMethod({ method: "self_edit.create", transport: "rest", rest: { verb: "POST", route: `${HARNESS_PREFIX}/self-edit/jobs`, status: 200 },
    summary: "Request scoped local self-edit work; the returned requested phase does not imply execution or verified capture",
    params: SelfEditCreate, result: SelfEditStatus, errors: ["self_edit_invalid", "self_edit_not_found", "self_edit_conflict"],
    scope: Scope.AdminOperator, host: "createSelfEditJob", hostStatus: "EXISTS", idempotent: true }),
  defineMethod({ method: "self_edit.status", transport: "rest", rest: { verb: "GET", route: `${HARNESS_PREFIX}/self-edit/jobs/{job_id}`, status: 200 },
    summary: "Read the durable status of a self-edit job in a visible session", params: z.strictObject({ job_id: Id }), result: SelfEditStatus,
    errors: ["self_edit_not_found"], scope: Scope.SessionsRead, host: "getSelfEditJob", hostStatus: "EXISTS", idempotent: true }),
  defineMethod({ method: "self_edit.cancel", transport: "rest", rest: { verb: "POST", route: `${HARNESS_PREFIX}/self-edit/jobs/{job_id}/cancel`, status: 200 },
    summary: "Request cancellation; completion waits for the effect owner to verify cleanup", params: command, result: SelfEditStatus,
    errors: ["self_edit_invalid", "self_edit_not_found", "self_edit_conflict"], scope: Scope.AdminOperator, host: "cancelSelfEditJob", hostStatus: "EXISTS", idempotent: true }),
  defineMethod({ method: "self_edit.retry", transport: "rest", rest: { verb: "POST", route: `${HARNESS_PREFIX}/self-edit/jobs/{job_id}/retry`, status: 200 },
    summary: "Retry an eligible blocked job with its original authorization and deadline", params: command, result: SelfEditStatus,
    errors: ["self_edit_invalid", "self_edit_not_found", "self_edit_conflict"], scope: Scope.AdminOperator, host: "retrySelfEditJob", hostStatus: "EXISTS", idempotent: true }),
]);
