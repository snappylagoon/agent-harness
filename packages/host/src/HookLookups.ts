/**
 * The host's read-only lookups for plugin hooks (`docs/PLUGIN_CAPABILITIES.md`, "Host lookups"). Every query is pinned to the tenant of
 * the hook payload and that tenant must be the host's own; only the project bound to the payload's session is readable. The views are
 * plain objects: no entity, no unit of work. There is no write method.
 */

import type { SessionEnv } from "@agent-harness/sessions";
import type { IHookIssueView, IHookLookups, IHookLookupSource, IHookProjectView, IHookSessionView } from "@agent-harness/kernel";
import type { IssueState } from "@agent-harness/core";

const MAX_LISTED = 100;

type WithEnv = <T>(work: (env: SessionEnv) => PromiseLike<T>) => Promise<T>;

const issueView = (issue: { id: string; number: number; title: string; state: string; body: string }): IHookIssueView => ({ id: issue.id, number: issue.number, title: issue.title, status: issue.state, body: issue.body });

/** The lookup source of a host: `withEnv` runs a read, `tenant()` is the host's tenant. */
export function hostLookupSource(withEnv: WithEnv, tenant: () => string): IHookLookupSource {
  return (scope): IHookLookups => {
    // the payload's tenant must be the host's: otherwise nothing is readable
    const same = (): boolean => scope.tenant === tenant();
    const bound = (env: SessionEnv) => env.uow.sessionProjects.get(scope.sessionId);
    return {
      getIssue: async (number) =>
        !same() ? null : await withEnv(async (env) => {
          const binding = await bound(env);
          const issue = binding === null ? null : await env.uow.issues.getByNumber(scope.tenant, binding.projectId, number);
          return issue === null ? null : issueView(issue);
        }),
      listIssues: async (filter) =>
        !same() ? [] : await withEnv(async (env) => {
          const binding = await bound(env);
          if (binding === null) {
            return [];
          }
          const limit = Math.min(MAX_LISTED, Math.max(1, filter?.limit ?? MAX_LISTED));
          const rows = await env.uow.issues.list(scope.tenant, { projectId: binding.projectId, limit, ...(filter?.status === undefined ? {} : { state: filter.status as IssueState }) });
          return rows.map(issueView);
        }),
      getSession: async (): Promise<IHookSessionView | null> =>
        !same() ? null : await withEnv(async (env) => {
          const session = await env.uow.sessions.get(scope.sessionId);
          if (session === null || session.tenant !== scope.tenant) {
            return null;
          }
          const binding = await bound(env);
          return { id: session.id, ...(session.title === null ? {} : { title: session.title }), ...(binding === null ? {} : { projectId: binding.projectId }) };
        }),
      getProject: async (): Promise<IHookProjectView | null> =>
        !same() ? null : await withEnv(async (env) => {
          const binding = await bound(env);
          const project = binding === null ? null : await env.uow.projects.get(scope.tenant, binding.projectId);
          return project === null ? null : { id: project.id, name: project.name };
        }),
    };
  };
}
