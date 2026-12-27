import { HostLogKind, HostLogLevel, hostLog } from "@agent-harness/core/HostLog";
import { workspaceHead } from "@agent-harness/plugin-projects";
import type { ISessionUnitOfWork, IWorkspaceProbe } from "@agent-harness/sessions";

export function workspaceProbe(
  foldersOf: (sessionId: string, uow?: ISessionUnitOfWork) => Promise<readonly string[]>,
  readHead: (path: string) => Promise<{ branch: string | null } | null> = workspaceHead,
): IWorkspaceProbe {
  return {
    folders: async (sessionId, uow) => {
      try {
        const paths = await foldersOf(sessionId, uow);
        // Release once for the whole batch. No folder reader can touch the turn's unit.
        const inspect = async () => Promise.all(paths.map(async (path) => ({ path, state: await readHead(path) })));
        const states = uow === undefined ? await inspect() : await uow.outside(inspect);
        return states.flatMap(({ path, state }) => (state === null ? [] : [{ path, branch: state.branch }]));
      } catch (error) {
        hostLog(HostLogLevel.Warn, HostLogKind.WorkspaceProbe, { sessionId, error: error instanceof Error ? error.message : String(error) });
        return null;
      }
    },
  };
}
