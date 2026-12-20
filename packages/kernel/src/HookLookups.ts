import { requireHookCapability } from "./CapabilityCtx";
import type { IGuardOptions } from "./CapabilityCtx";

export const HostLookup = {
  Issue: "issue",
  Issues: "issues",
  Session: "session",
  Project: "project",
} as const;
export type HostLookup = (typeof HostLookup)[keyof typeof HostLookup];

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

export interface IHookLookups {
  getIssue(number: number): Promise<IHookIssueView | null>;
  listIssues(filter?: IHookIssueFilter): Promise<readonly IHookIssueView[]>;
  getSession(): Promise<IHookSessionView | null>;
  getProject(): Promise<IHookProjectView | null>;
}

export interface IHookLookupScope {
  readonly tenant: string;
  readonly sessionId: string;
}

export type IHookLookupSource = (scope: IHookLookupScope) => IHookLookups;

export function requireLookupAccess(options: IGuardOptions): void {
  requireHookCapability(options, "observe");
}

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
