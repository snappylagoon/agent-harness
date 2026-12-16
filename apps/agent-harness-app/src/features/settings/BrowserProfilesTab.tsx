import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useReducer, useState } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { notifyError } from "../../lib/Toast";
import { BrowserProfileEditorKind, BrowserProfileEventKind, CLOSED_BROWSER_PROFILE_EDITOR, OutdatedReason, reduceBrowserProfileEditor } from "./BrowserProfileEditor";
import { BrowserProfileEditorDialog } from "./BrowserProfileEditorDialog";
import { filterProfiles, modeLabel, patternCountLabel, sortProfiles } from "./BrowserProfiles";
import { CollectionToolbar } from "./CollectionToolbar";
import { LOCKED_HEADER, ScrollPages } from "./ScrollPages";

// The Browser profiles tab of the settings screen (docs/BROWSER_PROFILES.md): the named allow and deny lists of sites the browser may open. A list with search, New, and Edit and Delete
// per row; the editor is BrowserProfileEditorDialog, driven by the reducer held here. Only an operator is offered the tab (SettingsNav).

export function BrowserProfilesTab() {
  const client = useClient();
  const queries = useQueryClient();
  const list = useQuery({ queryKey: keys.commands.browserProfiles, queryFn: async () => (await client.browserProfiles.list({})).items, retry: false });
  const [search, setSearch] = useState("");
  const [editor, dispatch] = useReducer(reduceBrowserProfileEditor, CLOSED_BROWSER_PROFILE_EDITOR);
  const [removing, setRemoving] = useState<string | null>(null);
  const rows = sortProfiles(list.data ?? []);
  const shown = filterProfiles(rows, search);
  const remove = useMutation({
    mutationFn: (id: string) => client.browserProfiles.delete({ profileId: id }),
    onSuccess: () => {
      setRemoving(null);
      void queries.invalidateQueries({ queryKey: keys.commands.browserProfiles });
    },
    onError: (error) => {
      setRemoving(null);
      notifyError(error);
    },
  });
  // a refetched list that no longer says what the draft was opened on (changed, or gone) outdates the draft still being written
  const target = editor.kind === BrowserProfileEditorKind.Editing ? editor.target : null;
  const seen = target === null ? undefined : list.data?.find((one) => one.id === target.id);
  const seenRevision = seen?.revision ?? null;
  useEffect(() => {
    if (target !== null && list.data !== undefined && seenRevision !== target.revision) {
      dispatch({ kind: BrowserProfileEventKind.Outdated, reason: seenRevision === null ? OutdatedReason.Removed : OutdatedReason.Changed });
    }
  }, [target, list.data, seenRevision]);
  const doomed = rows.find((one) => one.id === removing);
  return (
    <section aria-label="Browser profiles">
      <CollectionToolbar noun="profiles" search={search} onSearch={setSearch} newLabel="New profile" onNew={() => dispatch({ kind: BrowserProfileEventKind.OpenNew })} onRefresh={() => void queries.invalidateQueries({ queryKey: keys.commands.browserProfiles })} refreshing={list.isFetching} />
      {list.isError ? <ProblemAlert message={messageOf(list.error)} /> : null}
      {list.data === undefined ? null : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No browser profile yet. Without one the browser may open any public site.</p>
      ) : shown.length === 0 ? (
        <p className="text-sm text-muted-foreground">No profile matches.</p>
      ) : (
        <ScrollPages items={shown} resetKey={search}>
          {(visible) => (
            <Table aria-label="Browser profiles list" className={LOCKED_HEADER}>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Mode</TableHead>
                  <TableHead>Sites</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visible.map((profile) => (
                  <TableRow key={profile.id} data-profile={profile.id}>
                    <TableCell className="max-w-72 align-middle">
                      <div className="truncate font-medium">{profile.name}</div>
                      {profile.description === "" ? null : <div className="truncate text-xs text-muted-foreground">{profile.description}</div>}
                    </TableCell>
                    <TableCell className="align-middle"><Badge variant="secondary" data-slot="mode">{modeLabel(profile.mode)}</Badge></TableCell>
                    <TableCell className="align-middle tabular-nums text-muted-foreground" data-slot="count">{patternCountLabel(profile)}</TableCell>
                    <TableCell className="align-middle">
                      <div className="flex h-(--chrome-control-height) items-center justify-end gap-1">
                        <Button type="button" variant="ghost" size="sm" aria-label={`Edit ${profile.name}`} onClick={() => dispatch({ kind: BrowserProfileEventKind.OpenEdit, profile })}>Edit</Button>
                        <Button type="button" variant="ghost" size="sm" aria-label={`Delete ${profile.name}`} onClick={() => setRemoving(profile.id)}>Delete</Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </ScrollPages>
      )}
      <BrowserProfileEditorDialog state={editor} dispatch={dispatch} />
      <AlertDialog open={doomed !== undefined} onOpenChange={(open) => (open ? undefined : setRemoving(null))}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete the profile {doomed?.name}?</AlertDialogTitle>
            <AlertDialogDescription>The profile goes; a place that uses it then has no profile and the browser may open any public site there.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" disabled={remove.isPending} onClick={() => (doomed === undefined ? undefined : remove.mutate(doomed.id))}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
