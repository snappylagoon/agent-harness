import { useQueryClient } from "@tanstack/react-query";

import { assertNever } from "@agent-harness/client-sdk";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { notifyError, notifySuccess } from "../../lib/Toast";
import { navigate, pathFor } from "../../router/Router";
import { BOARD_ROUTE } from "../../screens/board/paths";
import { SESSION_ROUTE } from "../../screens/sessions/paths";
import { SessionPlacement, sessionDropPath } from "../navigation/Routes";
import type { SessionMenuHandlers } from "../sessions/SessionMenu";
import { RowAction } from "./RowMenu";

// What each action of a row's context menu does (`RowMenu.ts` says which rows offer which). The dialog actions are the session menu's own
// handlers (`useSessionMenu`), the rest navigation and two existing calls: `turns.cancel` (no turn id: the turn that has not ended) and `sessions.mark_seen`.

export type RowTarget = {
  readonly id: string;
  /** The orchestrator a sub-agent belongs to. */
  readonly rootId: string | null;
  /** The session menu's handlers for this row; a sub-agent row has none. */
  readonly dialogs?: SessionMenuHandlers;
};

export function useRowActionRunner(): (action: RowAction, target: RowTarget) => void {
  const client = useClient();
  const queries = useQueryClient();
  const refresh = (): Promise<void> =>
    Promise.all([
      queries.invalidateQueries({ queryKey: keys.agents.all }),
      queries.invalidateQueries({ queryKey: keys.sessions.attentionAll }),
    ]).then(() => undefined);
  return (action, { id, rootId, dialogs }) => {
    switch (action) {
      case RowAction.Open:
        return navigate(pathFor(SESSION_ROUTE, { id }));
      case RowAction.OpenSplit:
        return navigate(sessionDropPath(id, SessionPlacement.Right));
      case RowAction.OpenParent:
        return rootId === null ? undefined : navigate(pathFor(SESSION_ROUTE, { id: rootId }));
      case RowAction.OpenTasks:
        return navigate(BOARD_ROUTE);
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
