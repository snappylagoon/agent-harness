import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { notifySuccess } from "../../lib/Toast";
import { sessionName, titleProblem } from "./Edit";

// The three small dialogs of a session's menu. Each takes the session it is about (null while closed) and keeps the last one for the closing
// animation, so its text does not blank out. Rename shows a refusal in place; Archive and Delete confirm, and their failure is a toast (Actions.ts).

export type SessionRef = { readonly id: string; readonly title: string | null };

/** The last non-null value: a dialog keeps naming its session while it fades out. */
export function useLast<T>(value: T | null): T | null {
  const last = useRef<T | null>(value);
  if (value !== null) {
    last.current = value;
  }
  return value ?? last.current;
}

export function RenameSessionDialog({ session, onClose }: { session: SessionRef | null; onClose: () => void }) {
  const shown = useLast(session);
  return (
    <Dialog open={session !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent>{shown === null ? null : <RenameForm key={shown.id} session={shown} onClose={onClose} />}</DialogContent>
    </Dialog>
  );
}

function RenameForm({ session, onClose }: { session: SessionRef; onClose: () => void }) {
  const client = useClient();
  const queries = useQueryClient();
  const [text, setText] = useState(session.title ?? "");
  const [touched, setTouched] = useState(false);
  const problem = titleProblem(text);
  const save = useMutation({
    mutationFn: () => client.sessions.update({ sessionId: session.id, title: text.trim() }),
    onSuccess: async () => {
      await queries.invalidateQueries({ queryKey: keys.sessions.all });
      notifySuccess("Session renamed");
      onClose();
    },
  });
  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        setTouched(true);
        if (problem === null && !save.isPending) {
          save.mutate();
        }
      }}
    >
      <DialogHeader>
        <DialogTitle>Rename session</DialogTitle>
        <DialogDescription>A name you set is kept: the session is no longer named automatically.</DialogDescription>
      </DialogHeader>
      <Field data-invalid={touched && problem !== null}>
        <FieldLabel htmlFor="rename-session">Name</FieldLabel>
        <Input id="rename-session" autoFocus autoComplete="off" value={text} aria-invalid={touched && problem !== null} onChange={(event) => setText(event.target.value)} onFocus={(event) => event.currentTarget.select()} />
        {touched && problem !== null ? <FieldError>{problem}</FieldError> : null}
      </Field>
      {save.isError ? <ProblemAlert message={messageOf(save.error)} /> : null}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={save.isPending}>
          Save
        </Button>
      </DialogFooter>
    </form>
  );
}

export function ArchiveSessionDialog({ session, onClose, onConfirm }: { session: SessionRef | null; onClose: () => void; onConfirm: (session: SessionRef) => void }) {
  const shown = useLast(session);
  return (
    <AlertDialog open={session !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Archive this session?</AlertDialogTitle>
          <AlertDialogDescription>
            {`"${sessionName(shown?.title ?? null)}" leaves your list and takes no new messages. It stays in Archived, where you can restore it or delete it for good.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            onClick={() => {
              if (shown !== null) {
                onConfirm(shown);
              }
              onClose();
            }}
          >
            Archive
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function DeleteSessionDialog({ session, onClose, onConfirm }: { session: SessionRef | null; onClose: () => void; onConfirm: (session: SessionRef) => void }) {
  const shown = useLast(session);
  return (
    <AlertDialog open={session !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete this session?</AlertDialogTitle>
          <AlertDialogDescription>{`"${sessionName(shown?.title ?? null)}" and its turns are removed. This cannot be undone.`}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={() => {
              if (shown !== null) {
                onConfirm(shown);
              }
              onClose();
            }}
          >
            Delete
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

