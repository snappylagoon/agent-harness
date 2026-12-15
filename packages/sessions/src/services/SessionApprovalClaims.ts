/**
 * Who looks at a pending approval (docs/specs/2026-12-14-events-pubsub-gaps-plan.md, I9). A claim is advisory: it says "I am on it" to
 * the other approvers, and an answer by someone else still settles the ask (the settle removes the claim in the same unit).
 *
 * | state | event | next |
 * |---|---|---|
 * | unclaimed | claim by p | claimed(p), `approval.claimed` |
 * | claimed(p) | claim by p | claimed(p), `expires_at` moves |
 * | claimed(p) | claim by q before `expires_at` | refused: `approval_claimed` |
 * | claimed(p) | release by p, or expiry | unclaimed (`approval.released` for a release) |
 * | any | the ask settles | the row is deleted |
 *
 * `eligibleApprovers` is who may be told about an ask and may claim it: the people who may run its origin session.
 */

import { AiCallerKind, type AiCaller } from "@agent-harness/core/Caller";
import { AiErrorCode } from "@agent-harness/core";
import { SessionAction } from "../Access";
import { SessionConflict, SessionNotFound } from "../Errors";
import { type SessionApprovalAsk, SessionApprovalState, approvalClaimState, ApprovalClaimStateKind } from "../records";
import { type PendingApproval, pendingApprovalOf } from "./SessionApprovals";
import { type SessionEnv, sessionAccess } from "./Support";

/** How long a claim holds unless it is refreshed or released. */
export const APPROVAL_CLAIM_TTL_SECONDS = 300;

/** The most asks one inbox page returns. */
const INBOX_LIMIT = 100;

function callerOf(id: string): AiCaller {
  return { id, name: null, kind: AiCallerKind.User };
}

/** The people who may run the origin session of an ask: its owner and, for a bound session, the project's owner and people. */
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

/** A pending approval with who holds it: only a live claim counts. */
export type InboxApproval = PendingApproval & { readonly claimedBy: string | null; readonly claimExpiresAt: Date | null };

export type ListApprovalInboxInput = {
  readonly caller: AiCaller;
  readonly limit?: number;
  /** The `nextCursor` of the page before. */
  readonly cursor?: string | null;
};

export type ApprovalInboxPage = { readonly items: readonly InboxApproval[]; readonly nextCursor: string | null };

/** The pending asks the caller may run the origin session of, oldest first, with their live claims. */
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

/** The pending ask the caller may run, else `ask_not_found` (a stranger learns nothing) or `not_pending`. */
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

/** Claim a pending approval for the caller (or refresh the caller's own claim). Another person's live claim: `approval_claimed`. */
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

/** Release the caller's claim. Another person's live claim: `approval_claimed`; no claim at all: nothing happens. */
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
