import { useQueryClient } from "@tanstack/react-query";

import { assertNever } from "@agent-harness/client-sdk";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { notifyError, notifySuccess } from "../../lib/Toast";
import { navigate, pathFor } from "../../router/Router";
import { BOARD_ROUTE } from "../../screens/board/paths";
import { SESSION_ROUTE } from "../../screens/sessions/paths";
import { GLOBAL_WORKSPACE, SessionPlacement, panePath, sessionDropPath, sessionPaneRequestPath } from "../navigation/Routes";
import { useResolvedWorkspace } from "../navigation/WorkspaceNavigation";
import type { SessionMenuHandlers } from "../sessions/SessionMenu";
import { RowAction } from "./RowMenu";


export type RowTarget = {
  readonly id: string;
  readonly rootId: string | null;
  readonly dialogs?: SessionMenuHandlers;
  readonly setPinned?: (id: string, pinned: boolean) => void;
  readonly removeFromFolder?: (id: string) => void;
};

export function useRowActionRunner(): (action: RowAction, target: RowTarget) => void {
  const client = useClient();
  const queries = useQueryClient();
  const domain = useResolvedWorkspace()?.scope ?? GLOBAL_WORKSPACE;
  const refresh = (): Promise<void> =>
    Promise.all([
      queries.invalidateQueries({ queryKey: keys.subagents.all }),
      queries.invalidateQueries({ queryKey: keys.sessions.attentionAll }),
    ]).then(() => undefined);
  return (action, { id, rootId, dialogs, setPinned, removeFromFolder }) => {
    const scope = rootId === null ? null : { ...domain, sessionId: rootId };
    switch (action) {
      case RowAction.Open:
        return navigate(scope !== null && id === scope.sessionId
          ? panePath(scope, `chat:${id}`)
          : (scope && sessionPaneRequestPath(scope, [id], SessionPlacement.Tab)) ?? pathFor(SESSION_ROUTE, { id }));
      case RowAction.OpenSplit:
        return navigate((scope && sessionPaneRequestPath(scope, [id], SessionPlacement.Right)) ?? sessionDropPath(id, SessionPlacement.Right));
      case RowAction.OpenParent:
        return scope === null ? undefined : navigate(panePath(scope, `chat:${scope.sessionId}`));
      case RowAction.OpenTasks:
        return navigate(BOARD_ROUTE);
      case RowAction.Pin:
        return setPinned?.(id, true);
      case RowAction.Unpin:
        return setPinned?.(id, false);
      case RowAction.RemoveFromFolder:
        return removeFromFolder?.(id);
      case RowAction.DeleteFolder:
        return undefined;
      case RowAction.CopyId:
        return void navigator.clipboard?.writeText(id).then(() => notifySuccess("Session id copied"), notifyError);
      case RowAction.MarkSeen:
        return void client.sessions.markSeen({ sessionId: id }).then(refresh, notifyError);
      case RowAction.Stop:
        return void client.turns.cancel({ sessionId: id }).then(refresh, notifyError);
      case RowAction.Rename:
        return dialogs?.onRename();
      case RowAction.Settings:
        return dialogs?.onSettings();
      case RowAction.Automation:
        return dialogs?.onAutomation();
      case RowAction.Archive:
        return dialogs?.onArchive();
      case RowAction.Restore:
        return dialogs?.onRestore();
      case RowAction.Delete:
        return dialogs?.onDelete();
      default:
        return assertNever(action, "row action");
    }
  };
}
