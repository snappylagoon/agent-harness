import { useQuery } from "@tanstack/react-query";
import { useReducer, useState } from "react";
import { isAgentError } from "@agent-harness/client-sdk";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { canSubmitCreate, createParams, initialCreateForm, validateWorkspaceName } from "./CreateWorkspaceForm";
import type { CreateWorkspaceForm } from "./CreateWorkspaceForm";
import { RunSetupKind, runSetupInTerminal } from "./RunSetup";
import {
  WorkspaceDialogEventKind,
  WorkspaceDialogStatus,
  initialWorkspaceDialog,
  reduceWorkspaceDialog,
  workspaceDialogBusy,
  workspaceDialogEditable,
} from "./WorkspaceDialogState";
import type { WorkspaceDialogError } from "./WorkspaceDialogState";
import { workspaceErrorMessage } from "./WorkspaceMessages";
import { setupResultLine, setupRuns } from "./WorkspaceSetup";

// The New task folder dialog (docs/APP.md, "Right sidebar"). One reducer (`WorkspaceDialogState`) owns Idle, Submitting, Done and Failed. A submit calls
// `projects.workspaces.create`, then, for each repo the plan (`setupRuns`) allows, approves the command (only when the person ticked Approve) and types it
// once in a terminal pane. A setup that is not approved never runs.

interface CreateResult {
  readonly name: string;
  readonly repos: readonly { readonly name: string; readonly mode: string; readonly warnings: readonly string[] }[];
  readonly lines: readonly string[];
}

export const NO_DOCK_NOTE = "Open a dock to run the setup";

const errorOf = (error: unknown): WorkspaceDialogError =>
  isAgentError(error)
    ? { code: error.code, message: workspaceErrorMessage(error), details: error.details }
    : { code: null, message: messageOf(error), details: null };

export function CreateWorkspaceDialog({ projectId, taken, onClose }: { readonly projectId: string; readonly taken: readonly string[]; readonly onClose: () => void }) {
  const client = useClient();
  const detail = useQuery({ queryKey: keys.projects.get(projectId), queryFn: () => client.projects.get({ projectId }), retry: false });
  const repoNames = (detail.data?.repos ?? []).map((repo) => repo.name);
  const [form, setForm] = useState<CreateWorkspaceForm | null>(null);
  const [shared, setShared] = useState("");
  const [state, dispatch] = useReducer(reduceWorkspaceDialog<CreateResult>, undefined, initialWorkspaceDialog<CreateResult>);
  // The form starts when the project answers: every repo ticked.
  const current = form ?? initialCreateForm(repoNames);
  const change = (patch: Partial<CreateWorkspaceForm>): void => setForm({ ...current, ...patch });
  const nameMessage = current.name === "" ? null : validateWorkspaceName(current.name, taken);
  const editable = workspaceDialogEditable(state);
  const busy = workspaceDialogBusy(state);
  const canSubmit = editable && detail.isSuccess && canSubmitCreate(current, taken);
  const hasSetup = current.setup.trim() !== "";

  const toggleRepo = (name: string, on: boolean): void =>
    change({ repos: on ? [...current.repos, name] : current.repos.filter((repo) => repo !== name) });

  const submit = async (): Promise<void> => {
    if (!canSubmit) return;
    dispatch({ kind: WorkspaceDialogEventKind.Submit });
    const withShared = { ...current, sharedDirectories: shared.split("\n") };
    try {
      const params = createParams(withShared, projectId, repoNames);
      const { repos, sharedDirectories, ...rest } = params;
      const created = await client.projects.workspaces.create({
        ...rest,
        ...(repos === undefined ? {} : { repos: [...repos] }),
        ...(sharedDirectories === undefined ? {} : { sharedDirectories: [...sharedDirectories] }),
      });
      const plan = setupRuns(created, current.approveSetup);
      const notes: string[] = [];
      const started: string[] = [];
      const hashes = new Map<string, string>();
      for (const item of plan.approve) {
        try {
          const approved = await client.projects.workspaces.setupApprove({ projectId, repo: item.repo, command: item.command });
          hashes.set(item.repo, approved.hash);
          notes.push(`${item.repo}: approved (hash ${approved.hash.slice(0, 12)})`);
        } catch (error) {
          notes.push(`${item.repo}: setup not approved: ${errorOf(error).message}`);
        }
      }
      for (const run of plan.run) {
        // A command that needed approval runs only after the host approved it.
        if (run.hash === null && !hashes.has(run.repo)) continue;
        const result = await runSetupInTerminal(client, projectId, run);
        if (result.kind === RunSetupKind.Ran) started.push(run.repo);
        else notes.push(`${run.repo}: ${result.kind === RunSetupKind.NoDock ? NO_DOCK_NOTE : result.message}`);
      }
      const lines = [...setupResultLine(created, started).map((line) => line.text), ...notes];
      dispatch({ kind: WorkspaceDialogEventKind.Succeeded, result: { name: created.name, repos: created.repos.map((repo) => ({ name: repo.name, mode: repo.mode, warnings: repo.warnings })), lines } });
    } catch (error) {
      dispatch({ kind: WorkspaceDialogEventKind.Failed, error: errorOf(error) });
    }
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent showCloseButton={false} aria-describedby="new-task-folder-help">
        <DialogTitle>New task folder</DialogTitle>
        <DialogDescription id="new-task-folder-help">A task folder holds one worktree for each repo you pick, on a branch of its own.</DialogDescription>
        {state.status === WorkspaceDialogStatus.Done ? (
          <div className="flex flex-col gap-2 text-sm" role="status">
            <p>Created task folder {state.result.name}.</p>
            <ul className="flex flex-col gap-1">
              {state.result.repos.map((repo) => (
                <li key={repo.name}>
                  {repo.name}: {repo.mode}
                  {repo.warnings.map((warning) => (
                    <span key={warning} className="block text-xs text-muted-foreground">{warning}</span>
                  ))}
                </li>
              ))}
              {state.result.lines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            <div className="flex justify-end">
              <Button type="button" onClick={onClose}>Close</Button>
            </div>
          </div>
        ) : (
          <form className="flex flex-col gap-3 text-sm" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
            <label className="flex flex-col gap-1">
              Name
              <Input aria-label="Task folder name" value={current.name} disabled={!editable} aria-invalid={nameMessage !== null} onChange={(event) => change({ name: event.target.value })} />
            </label>
            {nameMessage === null ? null : <p className="text-xs text-destructive">{nameMessage}</p>}
            <fieldset className="flex flex-col gap-1" disabled={!editable}>
              <legend>Repos</legend>
              {detail.isPending ? <span role="status">Loading repos</span> : null}
              {detail.isError ? <span role="alert">{messageOf(detail.error)}</span> : null}
              {repoNames.map((name) => (
                <label key={name} className="flex items-center gap-2">
                  <Checkbox aria-label={`Repo ${name}`} checked={current.repos.includes(name)} onCheckedChange={(on) => toggleRepo(name, on)} />
                  {name}
                </label>
              ))}
            </fieldset>
            <label className="flex flex-col gap-1">
              Base branch
              <Input aria-label="Base branch" placeholder="default branch" value={current.base} disabled={!editable} onChange={(event) => change({ base: event.target.value })} />
            </label>
            <label className="flex items-center gap-2">
              <Checkbox aria-label="Include folder repos" checked={current.includeFolders} disabled={!editable} onCheckedChange={(on) => change({ includeFolders: on })} />
              Include folder repos
            </label>
            <label className="flex flex-col gap-1">
              Shared directories (one per line)
              <textarea aria-label="Shared directories" className="min-h-16 rounded-md border bg-transparent p-2" value={shared} disabled={!editable} onChange={(event) => setShared(event.target.value)} />
            </label>
            <label className="flex flex-col gap-1">
              Setup command
              <Input aria-label="Setup command" value={current.setup} disabled={!editable} onChange={(event) => change({ setup: event.target.value, approveSetup: event.target.value.trim() === "" ? false : current.approveSetup })} />
            </label>
            {hasSetup ? (
              <label className="flex items-center gap-2">
                <Checkbox aria-label="Approve setup command" checked={current.approveSetup} disabled={!editable} onCheckedChange={(on) => change({ approveSetup: on })} />
                <span>Approve and run <code>{current.setup.trim()}</code> in a terminal</span>
              </label>
            ) : null}
            {state.status === WorkspaceDialogStatus.Failed ? <p role="alert" className="text-destructive">{state.error.message}</p> : null}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
              <Button type="submit" disabled={!canSubmit}>{busy ? "Creating" : "Create"}</Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
