import { useCallback } from "react";
import type { Dispatch } from "react";

import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";

import { messageOf } from "../../lib/Errors";
import { notifySuccess } from "../../lib/Toast";
import { DetailDialog } from "../inspect/DetailDialog";
import { AiMark } from "./AiIcon";
import { AiIconScope } from "./AiIcons";
import { KIND, linkModelId, nameOf, originBadge } from "./Catalogue";
import type { CatalogueRow, ModelCatalogue, RowKind } from "./Catalogue";
import { useApplyOps } from "./Hooks";
import type { CatalogueOp } from "./Hooks";
import { RowEditor } from "./RowEditor";
import { rowDetail } from "./RowDetail";
import { DialogEvent, DialogPhase, formShows, isEditable } from "./RowDialog";
import type { RowDialogEvent, RowDialogState, RowTarget } from "./RowDialog";

// The dialogs the Models tab opens over its lists, driven by one reducer (`RowDialog.ts`): the read-only view of a row, the editor form, and the question asked when a
// form with unsaved input is closed. The save runs here, so the form is a plain form and the phase (Saving, Failed) is the one source of what it shows.

const rowsOf = (catalogue: ModelCatalogue, kind: RowKind): readonly CatalogueRow[] => (kind === KIND.Model ? catalogue.models : kind === KIND.Provider ? catalogue.providers : catalogue.links);

/** The row a target names, or undefined for a new one (or one the catalogue no longer has). */
export const rowOfTarget = (catalogue: ModelCatalogue, target: RowTarget): CatalogueRow | undefined => (target.id === null ? undefined : rowsOf(catalogue, target.kind).find((one) => one.id === target.id));

export function RowDialogs({ catalogue, state, dispatch }: { catalogue: ModelCatalogue; state: RowDialogState; dispatch: Dispatch<RowDialogEvent> }) {
  const apply = useApplyOps();
  const onDirty = useCallback((dirty: boolean) => dispatch({ type: DialogEvent.Dirty, dirty }), [dispatch]);
  const save = (ops: CatalogueOp[], notice: string): void => {
    dispatch({ type: DialogEvent.Save });
    apply.mutate(ops, {
      onSuccess: () => {
        notifySuccess(notice);
        dispatch({ type: DialogEvent.Saved });
      },
      onError: (error) => dispatch({ type: DialogEvent.Failed, message: messageOf(error) }),
    });
  };
  const viewed = state.phase === DialogPhase.Viewing ? state.target : null;
  const viewedRow = viewed === null ? undefined : rowOfTarget(catalogue, viewed);
  const detail = viewed === null || viewedRow === undefined ? null : rowDetail(catalogue, viewed.kind, viewedRow);
  const origin = viewedRow === undefined ? null : originBadge(viewedRow);
  const editing = formShows(state) && "target" in state ? state.target : null;
  const title = editing === null ? "" : editing.id === null ? `Add ${editing.kind === KIND.Link ? "provider model" : editing.kind}` : `Edit ${nameOfTarget(catalogue, editing)}`;
  return (
    <>
      <DetailDialog
        open={viewed !== null}
        onOpenChange={(open) => (open ? undefined : dispatch({ type: DialogEvent.Close }))}
        title={detail?.title ?? ""}
        {...(viewed === null || viewedRow === undefined ? {} : { icon: viewMark(catalogue, viewed.kind, viewedRow, detail?.title ?? "") })}
        badges={origin === null ? undefined : <Badge variant={origin === "Patched" ? "secondary" : "outline"}>{origin}</Badge>}
        fields={detail?.fields ?? []}
        blocks={detail?.blocks}
        actions={
          viewed !== null && viewedRow !== undefined && isEditable(viewedRow) ? (
            <Button type="button" variant="outline" onClick={() => dispatch({ type: DialogEvent.Edit, target: viewed })}>
              Edit
            </Button>
          ) : undefined
        }
      />
      <Dialog open={editing !== null} onOpenChange={(open) => (open ? undefined : dispatch({ type: DialogEvent.Close }))}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-3xl" data-slot="row-editor-dialog">
          <DialogTitle className="sr-only">{title}</DialogTitle>
          {editing === null ? null : (
            <RowEditor
              key={`${editing.kind}:${editing.id ?? "new"}`}
              catalogue={catalogue}
              editing={editing}
              saving={state.phase === DialogPhase.Saving}
              failure={state.phase === DialogPhase.Failed ? state.message : null}
              onDirty={onDirty}
              onSave={save}
              onCancel={() => dispatch({ type: DialogEvent.Close })}
            />
          )}
        </DialogContent>
      </Dialog>
      <AlertDialog open={state.phase === DialogPhase.Discarding} // the buttons answer for themselves (`close-press`); an Escape or a press outside keeps editing
        onOpenChange={(open, details) => (open || details.reason === "close-press" ? undefined : dispatch({ type: DialogEvent.Keep }))}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard your changes?</AlertDialogTitle>
            <AlertDialogDescription>The form holds changes that are not saved. Closing it drops them.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => dispatch({ type: DialogEvent.Keep })}>Keep editing</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => dispatch({ type: DialogEvent.Discard })}>
              Discard
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** The mark in front of a viewed row: a provider has its own, a card or a provider model has its maker's. */
function viewMark(catalogue: ModelCatalogue, kind: RowKind, row: CatalogueRow, name: string) {
  return kind === KIND.Provider ? <AiMark name={name} provider={row.id} scope={AiIconScope.Provider} /> : <AiMark name={name} modelId={kind === KIND.Link ? linkModelId(catalogue, row) : row.id} scope={AiIconScope.Lab} />;
}

function nameOfTarget(catalogue: ModelCatalogue, target: RowTarget): string {
  const row = rowOfTarget(catalogue, target);
  return row === undefined ? "" : nameOf(row);
}
