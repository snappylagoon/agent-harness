import { useMutation, useQueryClient } from "@tanstack/react-query";
import { RotateCcwIcon, SaveIcon } from "lucide-react";
import { Suspense, lazy, useEffect, useReducer } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { DialogBody, DialogFooter } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { notifySuccess } from "../../lib/Toast";
import {
  SystemPromptEventKind as K,
  SystemPromptKind,
  canReset,
  canSave,
  confirmingReset,
  failure,
  initialDraft,
  reduceSystemPrompt,
  saving,
  shownText,
  wireText,
} from "./SystemPromptModel";
import type { SystemPromptState } from "./SystemPromptModel";


const SystemPromptCodeMirror = lazy(() => import("./SystemPromptCodeMirror"));

const LABEL: Readonly<Record<SystemPromptKind, string>> = { [SystemPromptKind.Replacement]: "Replace", [SystemPromptKind.Addition]: "Add" };

/** One of the two texts: the whole prompt ("Replace", which starts from the built-in text) or the addition ("Add"). It is saved at once, as a file of the host. */
export function SystemPromptEditor({ kind, state }: { kind: SystemPromptKind; state: SystemPromptState }) {
  const client = useClient();
  const queries = useQueryClient();
  const replacing = kind === SystemPromptKind.Replacement;
  const saved = state[kind];
  const start = replacing ? state.builtin : "";
  const [draft, send] = useReducer(reduceSystemPrompt, undefined, () => initialDraft(saved, start));
  useEffect(() => send({ kind: K.Sync, saved, start }), [saved, start]);
  const write = useMutation({
    mutationFn: ({ text }: { ticket: number; text: string | null }) => client.systemPrompt.set(replacing ? { replacement: text } : { addition: text }),
    onSuccess: (answer, { ticket }) => {
      send({ kind: K.Saved, ticket, saved: answer[kind] });
      notifySuccess("Saved");
    },
    onError: (error, { ticket }) => send({ kind: K.Rejected, ticket, message: messageOf(error) }),
    onSettled: () => queries.invalidateQueries({ queryKey: keys.systemPrompt }),
  });
  const busy = saving(draft);
  const text = shownText(draft);
  const save = (): void => {
    send({ kind: K.Save });
    write.mutate({ ticket: draft.ticket + 1, text: wireText(text) });
  };
  const reset = (): void => {
    send({ kind: K.ConfirmReset });
    write.mutate({ ticket: draft.ticket + 1, text: null });
  };
  const message = failure(draft);
  return (
    <>
      <DialogBody className="space-y-3">
        {message === null ? null : <ProblemAlert message={message} />}
        <div className="max-h-[55vh] w-full overflow-auto rounded-lg border border-input text-base transition-colors focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 md:text-sm dark:bg-input/30 [&_.cm-editor]:min-h-48!" data-slot="system-prompt-editor">
          <Suspense fallback={<div className="min-h-48" aria-busy="true" />}>
            <SystemPromptCodeMirror value={text} label={LABEL[kind]} onChange={(next) => send({ kind: K.Edit, text: next })} />
          </Suspense>
        </div>
      </DialogBody>
      <DialogFooter>
        {replacing ? (
          <Button type="button" size="sm" variant="outline" title="Use the built-in text again" disabled={!canReset(draft) || busy} onClick={() => send({ kind: K.AskReset })}>
            <RotateCcwIcon aria-hidden="true" data-icon="inline-start" />
            Reset
          </Button>
        ) : null}
        <Button type="button" size="sm" title={replacing ? "Save the replacement" : "Save the addition. Clear it and save to remove it"} disabled={!canSave(draft)} onClick={save}>
          {busy ? <Spinner className="mr-1 size-3.5" /> : <SaveIcon aria-hidden="true" data-icon="inline-start" />}
          Save
        </Button>
      </DialogFooter>
      <AlertDialog open={confirmingReset(draft)} onOpenChange={(open) => (open ? undefined : send({ kind: K.CancelReset }))}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Reset the system prompt?</AlertDialogTitle>
            <AlertDialogDescription>The replacement file is removed. The built-in text is used again.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction onClick={reset}>Reset</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
