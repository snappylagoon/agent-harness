/**
 * The approval of a promotion (docs/specs/SELF_EDIT_CORE_PLAN.md, S3.5). `requestApproval` runs the policy: `auto_approve` is recorded without asking;
 * `needs_user` publishes one `self_edit.approval_requested` event (the app shows the card, the notification service raises a `self_edit_approval`
 * notification) and waits for `self_edit.approval_answered`; no answer in time is a rejection. The answer is written to proof.json and proof.md.
 * Pure over its inputs: the channel, the clock and the writer are injected, so a test needs no bus, no timer and no disk.
 */
import { EventType } from "@agent-harness/event-bus";
import { abortableSleep, isBusGap } from "@agent-harness/event-bus";
import type { Bus } from "@agent-harness/event-bus";
import type { Sleep } from "@agent-harness/event-bus";
import { isDeepStrictEqual } from "node:util";

import { evaluate, PolicyDecision } from "./Policy";
import type { SelfEditPolicy } from "./Policy";
import { ApprovalBy, ApprovalDecision, withApproval, writeProof } from "./Proof";
import type { Approval, ProofBundle, ProofWriter } from "./Proof";

export const ANSWER = { Approve: "approve", Reject: "reject" } as const;
export type Answer = (typeof ANSWER)[keyof typeof ANSWER];

/** Ten minutes: a person is away from the keyboard sometimes, a candidate is not held forever. */
export const DEFAULT_APPROVAL_TIMEOUT_MS = 10 * 60 * 1000;

/** What the card shows: ids and small state only, never file contents. */
export type ApprovalRequest = {
  approvalId: string;
  sha: string;
  gates: { id: string; status: string }[];
  costUsd: number | string;
  costAsOf?: ProofBundle["costAsOf"];
  protectedTouched: string[];
  diffStat: { files: number; insertions: number; deletions: number };
  reasons: string[];
  context?: ApprovalContext;
};
export type ApprovalContext = { sessionId: string; jobId: string; attempt: number; baseSha: string; candidateSha: string; mergeSha: string; treeSha: string; artifactDigest: string; policyDigest: string };

/** Where the question goes and the answer comes from. `wait` resolves `null` when nothing came in `timeoutMs`. */
export type ApprovalChannel = {
  publish: (request: ApprovalRequest) => Promise<void>;
  wait: (approvalId: string, timeoutMs: number) => Promise<Answer | null>;
};

export type ApprovalDeps = {
  context?: ApprovalContext;
  bundle: ProofBundle;
  policy: SelfEditPolicy;
  channel: ApprovalChannel;
  now: () => Date;
  newId: () => string;
  /** With `dir` and `writer`, the answer is written to proof.json and proof.md. */
  dir?: string;
  writer?: ProofWriter;
  timeoutMs?: number;
};

export type ApprovalOutcome = { approved: boolean; approval: Approval; bundle: ProofBundle };

/** The wire object of the request event (snake_case on the bus). */
export function requestData(request: ApprovalRequest): Record<string, unknown> {
  return {
    ...(request.context === undefined ? {} : { session_id: request.context.sessionId, job_id: request.context.jobId, attempt: request.context.attempt,
      evidence: { base_sha: request.context.baseSha, candidate_sha: request.context.candidateSha, merge_sha: request.context.mergeSha, tree_sha: request.context.treeSha, artifact_digest: request.context.artifactDigest, policy_digest: request.context.policyDigest } }),
    approval_id: request.approvalId,
    sha: request.sha,
    gates: request.gates,
    cost_usd: request.costUsd,
    ...(request.costAsOf ? { cost_as_of: { parent_turn_id: request.costAsOf.parentTurnId, parent_seq: request.costAsOf.parentSeq, turn_count: request.costAsOf.turnCount } } : {}),
    protected_touched: request.protectedTouched,
    diff_stat: request.diffStat,
    reasons: request.reasons,
  };
}

export async function requestApproval(deps: ApprovalDeps): Promise<ApprovalOutcome> {
  if (deps.context !== undefined && (!deps.context.sessionId.trim() || !deps.context.jobId.trim() || !Number.isSafeInteger(deps.context.attempt) || deps.context.attempt < 1)) throw new Error("approval_scope_required");
  const { bundle } = deps;
  const result = evaluate(deps.policy, bundle);
  let approval: Approval;
  if (result.decision === PolicyDecision.AutoApprove) {
    approval = { decision: ApprovalDecision.AutoApproved, by: ApprovalBy.Policy, at: deps.now().toISOString() };
  } else {
    const approvalId = deps.newId();
    await deps.channel.publish({
      ...(deps.context === undefined ? {} : { context: deps.context }),
      approvalId,
      sha: bundle.sha,
      gates: bundle.gates.map((gate) => ({ id: gate.id, status: gate.status })),
      costUsd: bundle.costUsd,
      ...(bundle.costAsOf ? { costAsOf: bundle.costAsOf } : {}),
      protectedTouched: bundle.protectedTouched,
      diffStat: { files: bundle.diffStat.files, insertions: bundle.diffStat.insertions, deletions: bundle.diffStat.deletions },
      reasons: result.reasons,
    });
    const answer = await deps.channel.wait(approvalId, deps.timeoutMs ?? DEFAULT_APPROVAL_TIMEOUT_MS);
    const at = deps.now().toISOString();
    if (answer === ANSWER.Approve) approval = { decision: ApprovalDecision.Approved, by: ApprovalBy.User, at };
    else if (answer === ANSWER.Reject) approval = { decision: ApprovalDecision.Rejected, by: ApprovalBy.User, at };
    else approval = { decision: ApprovalDecision.Rejected, by: ApprovalBy.Timeout, at };
  }
  const done = withApproval(bundle, approval);
  if (deps.dir !== undefined && deps.writer !== undefined) writeProof(deps.dir, done, deps.writer);
  return { approved: approval.decision !== ApprovalDecision.Rejected, approval, bundle: done };
}

/** The channel over a bus: the request is published, the answer is the first `self_edit.approval_answered` of that id (read from the head at publish time). */
export function busApprovalChannel(bus: Bus, sleep: Sleep = abortableSleep): ApprovalChannel {
  let after = 0;
  let requested: ApprovalRequest | null = null;
  return {
    publish: async (request) => {
      after = await bus.head();
      requested = structuredClone(request);
      await bus.publish({ id: request.approvalId, type: EventType.SelfEditApprovalRequested, source: "host", subject: null, data: requestData(request) });
    },
    wait: async (approvalId, timeoutMs) => {
      if (requested?.approvalId !== approvalId) throw new Error("approval_request_required");
      const saved = requested;
      const expected = requestData(saved);
      const stop = new AbortController();
      const answered = (async (): Promise<Answer | null> => {
        for await (const item of bus.subscribe([EventType.SelfEditApprovalAnswered], { after, signal: stop.signal })) {
          if (isBusGap(item)) continue;
          const event = item;
          if (event.data["approval_id"] !== approvalId) continue;
          if (saved.context) {
            if (["session_id", "job_id", "attempt"].some(key => event.data[key] !== expected[key]) || !isDeepStrictEqual(event.data.evidence, expected.evidence)) continue;
          }
          return event.data["decision"] === ANSWER.Approve ? ANSWER.Approve : ANSWER.Reject;
        }
        return null;
      })();
      const expired = sleep(timeoutMs, stop.signal).then(() => null);
      try {
        return await Promise.race([answered, expired]);
      } finally {
        stop.abort();
      }
    },
  };
}
