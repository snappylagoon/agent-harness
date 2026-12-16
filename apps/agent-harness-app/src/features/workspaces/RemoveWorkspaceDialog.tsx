import { useReducer, useState } from "react";
import { isAgentError } from "@agent-harness/client-sdk";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { useClient } from "../../client/ClientProvider";
import { messageOf } from "../../lib/Errors";
import { branchOutcomeLines, removeOffer, removeParams } from "./RemovePreflight";
import type { BranchOutcomeLike, RemoveItem } from "./RemovePreflight";
import {
  WorkspaceDialogEventKind,
  WorkspaceDialogStatus,
  initialWorkspaceDialog,
  reduceWorkspaceDialog,
  workspaceDialogBusy,
} from "./WorkspaceDialogState";
import type { WorkspaceDialogError } from "./WorkspaceDialogState";
import { workspaceErrorMessage } from "./WorkspaceMessages";

// The Remove dialog (docs/APP.md, "Right sidebar"). It shows what the list says (dirty, unmerged, in use), removes WITHOUT force, and on a refusal shows
// the message and the at-risk ignored files from the error details. The Force switch shows only when `removeOffer` allows it (never in use, never a
// protected path). After Done it shows the fate of each branch.

const FILE_CAP = 20;

interface RemoveResult {
  readonly lines: readonly string[];
}

const errorOf = (error: unknown): WorkspaceDialogError =>
  isAgentError(error)
    ? { code: error.code, message: workspaceErrorMessage(error), details: error.details }
    : { code: null, message: messageOf(error), details: null };

export function RemoveWorkspaceDialog({ projectId, item, onClose }: { readonly projectId: string; readonly item: RemoveItem; readonly onClose: () => void }) {
  const client = useClient();
  const [state, dispatch] = useReducer(reduceWorkspaceDialog<RemoveResult>, undefined, initialWorkspaceDialog<RemoveResult>);
  const [force, setForce] = useState(false);
  const failure = state.status === WorkspaceDialogStatus.Failed ? { code: state.error.code ?? undefined, message: state.error.message, details: state.error.details } : null;
  const offer = removeOffer(item, failure);
  const busy = workspaceDialogBusy(state);
  const done = state.status === WorkspaceDialogStatus.Done;

  const submit = async (): Promise<void> => {
    dispatch({ kind: WorkspaceDialogEventKind.Submit });
    try {
      const result = await client.projects.workspaces.remove(removeParams(projectId, item.name, force));
      const lines = branchOutcomeLines(result.repos as readonly { repo: string; branch: BranchOutcomeLike }[]);
      dispatch({ kind: WorkspaceDialogEventKind.Succeeded, result: { lines } });
    } catch (error) {
      dispatch({ kind: WorkspaceDialogEventKind.Failed, error: errorOf(error) });
    }
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent showCloseButton={false} aria-describedby="remove-task-folder-help">
        <DialogTitle>Remove task folder {item.name}</DialogTitle>
        <DialogDescription id="remove-task-folder-help">The worktrees of this task folder are removed from disk.</DialogDescription>
        {done ? (
          <div className="flex flex-col gap-2 text-sm" role="status">
            <p>Removed task folder {item.name}.</p>
            <ul>
              {state.result.lines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            <div className="flex justify-end">
              <Button type="button" onClick={onClose}>Close</Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-3 text-sm">
            {offer.blockers.length === 0 ? <p>Nothing blocks the removal.</p> : null}
            <ul aria-label="Removal checks" className="flex flex-col gap-1">
              {offer.blockers.map((blocker) => (
                <li key={`${blocker.kind}/${blocker.repo ?? ""}`} data-kind={blocker.kind}>
                  {blocker.text}
                  {blocker.files.length === 0 ? null : (
                    <ul className="ml-4 list-disc text-xs">
                      {blocker.files.slice(0, FILE_CAP).map((file) => (
                        <li key={file}>{file}</li>
                      ))}
                      {blocker.files.length > FILE_CAP ? <li>and {blocker.files.length - FILE_CAP} more</li> : null}
                      <li className="list-none text-muted-foreground">This list may be incomplete.</li>
                    </ul>
                  )}
                </li>
              ))}
            </ul>
            {state.status === WorkspaceDialogStatus.Failed ? <p role="alert" className="text-destructive">{state.error.message}</p> : null}
            {offer.canForce && (offer.forceNeeded || state.status === WorkspaceDialogStatus.Failed) ? (
              <label className="flex items-center gap-2">
                <Switch aria-label="Force remove" checked={force} disabled={busy} onCheckedChange={setForce} />
                Force remove
              </label>
            ) : null}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
              <Button type="button" variant="destructive" disabled={busy} onClick={() => void submit()}>{busy ? "Removing" : "Remove"}</Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
