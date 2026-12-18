import { requireHookCapability } from "./CapabilityCtx";
import type { IGuardOptions } from "./CapabilityCtx";

/**
 * The read-only host lookups a plugin hook may call (`call.lookups`). Wire strings, one home. There is no write lookup:
 * a future write needs an explicit `access: write` grant and its own method; none is offered now.
 */
export const HostLookup = {
  Issue: "issue",
  Issues: "issues",
  Session: "session",
  Project: "project",
} as const;
export type HostLookup = (typeof HostLookup)[keyof typeof HostLookup];

/** Plain read-only views. Structural: the kernel does not import the storage or sessions packages. */
export interface IHookIssueView {
  readonly id: string;
  readonly number: number;
  readonly title: string;
  readonly status: string;
  readonly body?: string;
}

export interface IHookIssueFilter {
  readonly status?: string;
  readonly limit?: number;
}

export interface IHookSessionView {
  readonly id: string;
  readonly title?: string;
  readonly projectId?: string;
}

export interface IHookProjectView {
  readonly id: string;
  readonly name?: string;
}

/**
 * Read-only lookups bound to the session of the hook payload. No method takes a tenant, a session or a project: a hook cannot
 * name another scope. Every method is async and read-only.
 */
export interface IHookLookups {
  getIssue(number: number): Promise<IHookIssueView | null>;
  listIssues(filter?: IHookIssueFilter): Promise<readonly IHookIssueView[]>;
  getSession(): Promise<IHookSessionView | null>;
  getProject(): Promise<IHookProjectView | null>;
}

/** The scope a hook call runs in, taken from its payload by the host. */
export interface IHookLookupScope {
  readonly tenant: string;
  readonly sessionId: string;
}

/** What the host implements: the lookups of one hook call, bound to its tenant and session. */
export type IHookLookupSource = (scope: IHookLookupScope) => IHookLookups;

/** A lookup needs `hooks_observe` or `hooks_gate`: throws `capability_denied` (after `onDenied`) with neither. Read at call time, so a revoke acts at once. */
export function requireLookupAccess(options: IGuardOptions): void {
  requireHookCapability(options, "observe");
}

/** The guarded lookups of one hook call: each method checks access when called, then reads from the source. No write method, no storage handle. */
export function scopeLookups(source: IHookLookupSource, options: IGuardOptions, scope: IHookLookupScope): IHookLookups {
  const inner = source(scope);
  return {
    async getIssue(number) {
      requireLookupAccess(options);
      return inner.getIssue(number);
    },
    async listIssues(filter) {
      requireLookupAccess(options);
      return inner.listIssues(filter);
    },
    async getSession() {
      requireLookupAccess(options);
      return inner.getSession();
    },
    async getProject() {
      requireLookupAccess(options);
      return inner.getProject();
    },
  };
}
