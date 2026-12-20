import { HostLogKind, HostLogLevel, hostLog } from "@agent-harness/core/HostLog";
import type { ISessionUnitOfWork, IWorkspaceProbe } from "@agent-harness/sessions";

import { createGitReader } from "./GitReader";
import type { GitReader } from "./GitReader";

export function workspaceProbe(
  foldersOf: (sessionId: string, uow?: ISessionUnitOfWork) => Promise<readonly string[]>,
  reader: GitReader = createGitReader(),
): IWorkspaceProbe {
  return {
    folders: async (sessionId, uow) => {
      try {
        const states = await Promise.all((await foldersOf(sessionId, uow)).map(async (path) => ({ path, state: await reader.read(path) })));
        return states.flatMap(({ path, state }) => (state === null ? [] : [{ path, branch: state.branch }]));
      } catch (error) {
        hostLog(HostLogLevel.Warn, HostLogKind.WorkspaceProbe, { sessionId, error: error instanceof Error ? error.message : String(error) });
        return null;
      }
    },
  };
}
