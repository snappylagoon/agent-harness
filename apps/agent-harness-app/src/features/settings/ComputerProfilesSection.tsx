import { useEffect, useReducer, useState } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

import { messageOf } from "../../lib/Errors";
import { filterProfiles, modeLabel, patternCountLabel, sortProfiles } from "./BrowserProfiles";
import { ComputerProfileEditorKind, ComputerProfileEventKind, CLOSED_COMPUTER_PROFILE_EDITOR, OutdatedReason, reduceComputerProfileEditor } from "./ComputerProfileEditor";
import { ComputerProfileEditorDialog } from "./ComputerProfileEditorDialog";
import { useComputerProfiles, useDeleteComputerProfile } from "./ComputerProfiles";
import { useIsOperator } from "./SettingsSidebar";

// The allowed applications list of Settings > Computer (docs/COMPUTER.md): the named allow and deny lists of windows an agent may use. Every caller reads it; only an operator
// (config:admin) sees New, Edit and Delete. The editor is ComputerProfileEditorDialog, driven by the reducer held here.

export function ComputerProfilesSection() {
  const operator = useIsOperator();
  const list = useComputerProfiles();
  const [search, setSearch] = useState("");
  const [editor, dispatch] = useReducer(reduceComputerProfileEditor, CLOSED_COMPUTER_PROFILE_EDITOR);
  const [removing, setRemoving] = useState<string | null>(null);
  const remove = useDeleteComputerProfile(() => setRemoving(null));
  const rows = sortProfiles(list.data ?? []);
  const shown = filterProfiles(rows, search);
  // a refetched list that no longer says what the draft was opened on (changed, or gone) outdates the draft still being written
  const target = editor.kind === ComputerProfileEditorKind.Editing ? editor.target : null;
  const seenRevision = target === null ? null : (list.data?.find((one) => one.id === target.id)?.revision ?? null);
  useEffect(() => {
    if (target !== null && list.data !== undefined && seenRevision !== target.revision) {
      dispatch({ kind: ComputerProfileEventKind.Outdated, reason: seenRevision === null ? OutdatedReason.Removed : OutdatedReason.Changed });
    }
  }, [target, list.data, seenRevision]);
  const doomed = rows.find((one) => one.id === removing);
  return (
    <div className="flex flex-col gap-3" data-slot="computer-profiles">
      {operator ? (
        <p data-slot="profile-attach-note" className="text-xs text-muted-foreground">
          A profile takes effect when an agent names it: set the agent file key computer_profile to the profile name or id. Until then every window may be granted.
        </p>
      ) : null}
      <div className="flex h-(--chrome-height) items-center gap-2">
        <input type="search" aria-label="Search profiles" placeholder="Search profiles" value={search} onChange={(event) => setSearch(event.target.value)} className="h-(--chrome-control-height) min-w-48 max-w-sm flex-1 rounded-md border bg-transparent px-2 text-sm" />
        {operator ? <Button type="button" size="sm" className="h-(--chrome-control-height)" onClick={() => dispatch({ kind: ComputerProfileEventKind.OpenNew })}>New profile</Button> : null}
      </div>
      {list.isError ? <ProblemAlert message={messageOf(list.error)} /> : null}
      {list.data === undefined ? null : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No computer profile yet. Without one an agent may use any window you grant.</p>
      ) : shown.length === 0 ? (
        <p className="text-sm text-muted-foreground">No profile matches.</p>
      ) : (
        <ul aria-label="Computer profiles list" className="flex flex-col divide-y rounded-md border">
          {shown.map((profile) => (
            <li key={profile.id} data-profile={profile.id} className="flex min-h-(--chrome-height) items-center gap-3 px-3 py-1">
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium">{profile.name}</div>
                {profile.description === "" ? null : <div className="truncate text-xs text-muted-foreground">{profile.description}</div>}
              </div>
              <Badge variant="secondary" data-slot="mode">{modeLabel(profile.mode)}</Badge>
              <span className="tabular-nums text-xs text-muted-foreground" data-slot="count">{patternCountLabel(profile)}</span>
              {operator ? (
                <div className="flex h-(--chrome-control-height) items-center gap-1">
                  <Button type="button" variant="ghost" size="sm" aria-label={`Edit ${profile.name}`} onClick={() => dispatch({ kind: ComputerProfileEventKind.OpenEdit, profile })}>Edit</Button>
                  <Button type="button" variant="ghost" size="sm" aria-label={`Delete ${profile.name}`} onClick={() => setRemoving(profile.id)}>Delete</Button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      <ComputerProfileEditorDialog state={editor} dispatch={dispatch} />
      <AlertDialog open={doomed !== undefined} onOpenChange={(open) => (open ? undefined : setRemoving(null))}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete the profile {doomed?.name}?</AlertDialogTitle>
            <AlertDialogDescription>The profile goes; an agent that names it then has no profile and may use any window you grant.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" disabled={remove.isPending} onClick={() => (doomed === undefined ? undefined : remove.mutate(doomed.id))}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
