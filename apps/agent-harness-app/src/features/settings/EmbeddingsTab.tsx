import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useReducer } from "react";

import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";

import { ProblemAlert } from "../../components/ProblemAlert";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { entryOf } from "../chat/Models";
import { ModelPicker } from "../models/ModelPicker";
import { useOfferings } from "../models/Offerings";
import { SettingsCategory, SettingsFact, SettingsGroup, SettingsRow } from "./Group";
import {
  EmbeddingsEventKind as K,
  INITIAL_EMBEDDINGS_DRAFT,
  NONE_LABEL,
  busy,
  canSave,
  confirmText,
  currentText,
  dialogOpen,
  embeddingBusy,
  isEmbeddingOffering,
  modelOfPicker,
  pickerValue,
  progressText,
  reduceEmbeddings,
  shownModel,
} from "./EmbeddingsModel";
import type { EmbeddingState, EmbeddingsEvent } from "./EmbeddingsModel";

const PROGRESS_MS = 5_000;

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Settings, Embeddings: the one embedding model of the host (host-wide, kept on the host, operators only). */
export function EmbeddingsTab() {
  const client = useClient();
  const queries = useQueryClient();
  const state = useQuery({
    queryKey: keys.config.embedding,
    queryFn: () => client.embedding.get({}),
    refetchInterval: (query) => (query.state.data !== undefined && embeddingBusy(query.state.data) ? PROGRESS_MS : false),
  });
  const offerings = useOfferings();
  const entries = useMemo(() => (offerings.data ?? []).filter(isEmbeddingOffering).map(entryOf), [offerings.data]);
  const current = state.data?.model ?? "none";
  const [draft, send] = useReducer((was: typeof INITIAL_EMBEDDINGS_DRAFT, event: EmbeddingsEvent) => reduceEmbeddings(was, event, current), INITIAL_EMBEDDINGS_DRAFT);
  const save = useMutation({
    mutationFn: (model: string) => client.embedding.set({ model, confirm: true }),
    onSuccess: () => send({ kind: K.Saved }),
    onError: (error) => send({ kind: K.Rejected, message: messageOf(error) }),
    onSettled: () => {
      void queries.invalidateQueries({ queryKey: keys.config.embedding });
      void queries.invalidateQueries({ queryKey: keys.config.doctor });
    },
  });
  const run = (): void => {
    if (draft.picked === null) return;
    send({ kind: K.Confirm });
    save.mutate(draft.picked);
  };
  const saveNow = (): void => {
    if (draft.picked === null) return;
    if (draft.picked === "none") {
      send({ kind: K.Save });
      save.mutate(draft.picked);
      return;
    }
    send({ kind: K.Save });
  };
  const loaded: EmbeddingState | undefined = state.data;
  const progress = loaded === undefined ? null : progressText(loaded);
  return (
    <div className="flex flex-col gap-8" aria-label="Embeddings" role="region">
      <SettingsCategory title="Embedding model" description="One model for everything that is searched by meaning: memory, past chats, turn summaries, files and notes. It is kept on the host and applies to every window.">
        {state.isError ? <ProblemAlert title="The embedding setting could not be read" message={messageOf(state.error)} /> : null}
        {loaded === undefined ? (
          state.isError ? null : <p role="status" className="px-1 text-sm text-muted-foreground">Loading</p>
        ) : (
          <>
            <SettingsGroup>
              <SettingsFact label="In use">{currentText(loaded)}</SettingsFact>
              {progress === null ? null : <SettingsFact label="Re-embedding"><span role="status" data-slot="embedding-progress">{progress}</span></SettingsFact>}
              <SettingsRow label="Model" htmlFor="embedding-model" description="A change asks you first. None keeps the old vectors but ignores them.">
                <div className="w-72 max-w-full">
                  <ModelPicker
                    id="embedding-model"
                    ariaLabel="Embedding model"
                    variant="popover"
                    entries={entries}
                    value={pickerValue(shownModel(draft, current))}
                    emptyLabel={NONE_LABEL}
                    disabled={busy(draft)}
                    onChange={(value) => send({ kind: K.Pick, model: modelOfPicker(value) })}
                  />
                </div>
              </SettingsRow>
              <div className="flex items-center justify-end gap-2 px-4 py-3">
                <Button type="button" className="h-(--chrome-control-height)" disabled={!canSave(draft, current)} onClick={saveNow}>
                  Save
                </Button>
              </div>
            </SettingsGroup>
            {draft.phase === "failed" ? <ProblemAlert title="The embedding model was not changed" message={draft.message} /> : null}
            {loaded.change.state === "failed" && loaded.change.reason !== null && draft.phase !== "failed" ? <ProblemAlert title="The last change did not finish" message={loaded.change.reason} /> : null}
          </>
        )}
      </SettingsCategory>
      <AlertDialog open={dialogOpen(draft)} onOpenChange={(open) => (open ? undefined : send({ kind: K.Cancel }))}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Change the embedding model?</AlertDialogTitle>
            <AlertDialogDescription data-slot="embedding-confirm-text">{confirmText(draft.picked ?? "")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction data-slot="embedding-confirm" onClick={run}>
              Change and re-embed
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
