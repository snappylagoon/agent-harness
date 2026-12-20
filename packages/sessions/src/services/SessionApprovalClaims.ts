
import { AiCallerKind, AiErrorCode, type AiCaller } from "@agent-harness/core";
import { SessionAction } from "../Access";
import { SessionConflict, SessionNotFound } from "../Errors";
import { type SessionApprovalAsk, SessionApprovalState, approvalClaimState, ApprovalClaimStateKind } from "../records";
import { type PendingApproval, pendingApprovalOf } from "./SessionApprovals";
import { type SessionEnv, sessionAccess } from "./Support";

export const APPROVAL_CLAIM_TTL_SECONDS = 300;

const INBOX_LIMIT = 100;

function callerOf(id: string): AiCaller {
  return { id, name: null, kind: AiCallerKind.User };
}

export async function eligibleApprovers(env: SessionEnv, ask: Pick<SessionApprovalAsk, "rootSessionId">): Promise<readonly string[]> {
  const root = await env.uow.sessions.get(ask.rootSessionId);
  if (root === null) {
    return [];
  }
  const candidates = new Set<string>([root.ownerId]);
  const binding = await env.uow.sessionProjects.get(root.id);
  if (binding !== null) {
    const project = await env.uow.projects.get(root.tenant, binding.projectId);
    if (project !== null) {
      if (project.ownerId !== null) {
        candidates.add(project.ownerId);
      }
      for (const one of await env.uow.projectPeople.list(project.id)) {
        candidates.add(one.person);
      }
    }
  }
  const eligible: string[] = [];
  for (const person of candidates) {
    if (await sessionAccess(env, callerOf(person), root, SessionAction.Run)) {
      eligible.push(person);
    }
  }
  return eligible;
}

export type InboxApproval = PendingApproval & { readonly claimedBy: string | null; readonly claimExpiresAt: Date | null };

export type ListApprovalInboxInput = {
  readonly caller: AiCaller;
  readonly limit?: number;
  readonly cursor?: string | null;
};

export type ApprovalInboxPage = { readonly items: readonly InboxApproval[]; readonly nextCursor: string | null };

export async function listApprovalInbox(env: SessionEnv, input: ListApprovalInboxInput): Promise<ApprovalInboxPage> {
  const limit = Math.max(1, Math.min(input.limit ?? INBOX_LIMIT, INBOX_LIMIT));
  const now = env.clock.now();
  const pending = await env.uow.approvalAsks.pending();
  const start = input.cursor === undefined || input.cursor === null ? 0 : pending.findIndex((ask) => ask.id === input.cursor) + 1;
  const allowed = new Map<string, boolean>();
  const visible: SessionApprovalAsk[] = [];
  let more = false;
  for (const ask of pending.slice(start)) {
    let may = allowed.get(ask.rootSessionId);
    if (may === undefined) {
      const root = await env.uow.sessions.get(ask.rootSessionId);
      may = root !== null && (await sessionAccess(env, input.caller, root, SessionAction.Run));
      allowed.set(ask.rootSessionId, may);
    }
    if (!may) {
      continue;
    }
    if (visible.length === limit) {
      more = true;
      break;
    }
    visible.push(ask);
  }
  const claims = new Map((await env.uow.approvalClaims.ofApprovals(visible.map((ask) => ask.id))).map((row) => [row.approvalId, row] as const));
  await env.uow.commit();
  const items = visible.map((ask): InboxApproval => {
    const state = approvalClaimState(claims.get(ask.id) ?? null, now);
    return state.kind === ApprovalClaimStateKind.Claimed
      ? { ...pendingApprovalOf(ask), claimedBy: state.claimedBy, claimExpiresAt: state.expiresAt }
      : { ...pendingApprovalOf(ask), claimedBy: null, claimExpiresAt: null };
  });
  return { items, nextCursor: more ? (visible[visible.length - 1]?.id ?? null) : null };
}

async function pendingAskOf(env: SessionEnv, caller: AiCaller, approvalId: string): Promise<SessionApprovalAsk> {
  const ask = await env.uow.approvalAsks.get(approvalId);
  const root = ask === null ? null : await env.uow.sessions.get(ask.rootSessionId);
  if (ask === null || root === null || !(await sessionAccess(env, caller, root, SessionAction.Run))) {
    throw new SessionNotFound("ask_not_found", `no approval ${approvalId}`);
  }
  if (ask.state !== SessionApprovalState.Pending) {
    throw new SessionConflict("not_pending", `approval ${approvalId} is ${ask.state}: it asks nobody anything now`);
  }
  return ask;
}

export type ClaimApprovalInput = { readonly caller: AiCaller; readonly approvalId: string; readonly ttlSeconds?: number };

export type ClaimApprovalOutput = { readonly approvalId: string; readonly claimedBy: string; readonly claimExpiresAt: Date };

export async function claimApproval(env: SessionEnv, input: ClaimApprovalInput): Promise<ClaimApprovalOutput> {
  const ask = await pendingAskOf(env, input.caller, input.approvalId);
  const now = env.clock.now();
  const expiresAt = new Date(now.getTime() + (input.ttlSeconds ?? APPROVAL_CLAIM_TTL_SECONDS) * 1000);
  const result = await env.uow.approvalClaims.claim(ask.id, input.caller.id, now, expiresAt);
  await env.uow.commit();
  if (result.outcome === "taken") {
    throw new SessionConflict(AiErrorCode.ApprovalClaimed, `approval ${input.approvalId} is claimed by ${result.claim.claimedBy}`);
  }
  return { approvalId: ask.id, claimedBy: input.caller.id, claimExpiresAt: result.claim.expiresAt };
}

export type ReleaseApprovalInput = { readonly caller: AiCaller; readonly approvalId: string };

export async function releaseApproval(env: SessionEnv, input: ReleaseApprovalInput): Promise<{ readonly released: boolean }> {
  const ask = await pendingAskOf(env, input.caller, input.approvalId);
  const held = approvalClaimState(await env.uow.approvalClaims.get(ask.id), env.clock.now());
  if (held.kind === ApprovalClaimStateKind.Claimed && held.claimedBy !== input.caller.id) {
    await env.uow.commit();
    throw new SessionConflict(AiErrorCode.ApprovalClaimed, `approval ${input.approvalId} is claimed by ${held.claimedBy}`);
  }
  const released = await env.uow.approvalClaims.release(ask.id, input.caller.id);
  await env.uow.commit();
  return { released };
}
