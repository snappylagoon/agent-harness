import { useEffect, useRef, useState } from "react";

import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { cn } from "cn";

import { BranchPane } from "./BranchPane";
import { ChangesMode } from "./BranchView";
import { chipText, countsText, offMessage, statusLabel, undoConfirmText, undoFiles } from "./Changes";
import type { ChangedFile, DiffFile, TurnChanges } from "./Changes";
import { DiffView } from "./DiffView";
import { useChangesTarget } from "./Focus";
import { useTurnChanges } from "./useTurnChanges";
import type { DiffAnswer } from "./useTurnChanges";

// The Changes pane of the dock (docs/APP.md, "Changes pane"): the turns of a session, newest first, with the files each changed and the lines added and removed. A file
// opens its diff; a turn can be put back (or it and every later turn) after a confirmation that names the files. A refusal (a file changed since, another session in the
// folder) is shown and changes nothing; a folder with no snapshots says why.

type Shown = { readonly turnId: string; readonly path: string };
type Asked = { readonly turnId: string; readonly after: boolean };
type Opened = { readonly file: DiffFile } | { readonly message: string } | null;

function FileRow({ file, shown, onOpen }: { file: ChangedFile; shown: boolean; onOpen: () => void }) {
  return (
    <li>
      <button type="button" data-slot="changes-file" data-path={file.path} aria-expanded={shown} onClick={onOpen} className="flex w-full items-baseline gap-2 rounded px-1 py-0.5 text-left text-xs hover:bg-muted">
        <span className="min-w-0 flex-1 truncate font-mono">{file.path}</span>
        <span className="text-muted-foreground">{statusLabel(file)}</span>
        <span className="tabular-nums text-muted-foreground">{countsText(file)}</span>
      </button>
    </li>
  );
}

/** The diff of the file that is open, read when it opens (the answer for a turn that has ended does not change). */
function OpenedDiff({ turnId, path, diff }: { turnId: string; path: string; diff: (turnId: string, path?: string) => Promise<DiffAnswer> }) {
  const [opened, setOpened] = useState<Opened>(null);
  useEffect(() => {
    let live = true;
    const done = (answer: DiffAnswer): void => {
      if (live) {
        setOpened("off" in answer ? { message: offMessage(answer.off, answer.detail) } : answer.files[0] === undefined ? { message: "This file has no diff." } : { file: answer.files[0] });
      }
    };
    diff(turnId, path).then(done, (error: unknown) => live && setOpened({ message: error instanceof Error ? error.message : "The diff could not be read." }));
    return () => {
      live = false;
    };
  }, [turnId, path, diff]);
  return opened === null ? null : "file" in opened ? <DiffView file={opened.file} /> : <p className="text-xs text-muted-foreground">{opened.message}</p>;
}

export function ChangesPane({ sessionId }: { sessionId: string | null }) {
  const changes = useTurnChanges(sessionId, { watch: true });
  const target = useChangesTarget();
  const [shown, setShown] = useState<Shown | null>(null);
  const [asked, setAsked] = useState<Asked | null>(null);
  const [refusal, setRefusal] = useState("");
  const [mode, setMode] = useState<ChangesMode>(ChangesMode.Turns);
  const root = useRef<HTMLDivElement>(null);

  // the chip of a turn card asks for its turn: scroll to it
  useEffect(() => {
    if (target === null || target.sessionId !== sessionId || changes.state !== "ready") {
      return;
    }
    const card = Array.from(root.current?.querySelectorAll<HTMLElement>("[data-slot=changes-turn]") ?? []).find((one) => one.dataset["turnId"] === target.turnId);
    card?.scrollIntoView?.({ block: "nearest" });
  }, [target?.nonce, sessionId, changes.state, changes.turns]);

  const withFiles = changes.turns.filter((turn) => turn.files.length > 0);
  const confirm = (): void => {
    const request = asked;
    setAsked(null);
    if (request === null) {
      return;
    }
    void changes.undo(request.turnId, request.after).then((answer) => {
      setRefusal(answer.ok ? "" : answer.message);
      if (answer.ok) {
        setShown(null);
      }
    });
  };
  const turnButtons = (turn: TurnChanges) => (
    <div className="flex gap-1">
      <Button type="button" size="xs" variant="outline" data-slot="changes-undo" onClick={() => setAsked({ turnId: turn.turnId, after: false })}>
        Undo
      </Button>
      <Button type="button" size="xs" variant="outline" data-slot="changes-undo" onClick={() => setAsked({ turnId: turn.turnId, after: true })}>
        Undo this and later turns
      </Button>
    </div>
  );

  let body;
  if (sessionId === null) {
    body = <p className="p-4 text-sm text-muted-foreground">Open a chat to see what its turns changed.</p>;
  } else if (changes.state === "loading") {
    body = <p className="p-4 text-sm text-muted-foreground">Loading changes</p>;
  } else if (changes.off !== null) {
    body = (
      <p data-slot="changes-off" role="status" className="p-4 text-sm text-muted-foreground">
        {offMessage(changes.off.reason, changes.off.detail)}
      </p>
    );
  } else if (withFiles.length === 0) {
    body = <p className="p-4 text-sm text-muted-foreground">No turn has changed a file yet.</p>;
  } else {
    body = (
      <ol className="flex flex-col gap-3 p-2">
        {withFiles.map((turn) => (
          <li key={turn.turnId} data-slot="changes-turn" data-turn-id={turn.turnId} className={cn("flex flex-col gap-1 rounded-md border p-2", target?.turnId === turn.turnId && "ring-1 ring-ring")}>
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium">{chipText(turn)}</span>
              {turnButtons(turn)}
            </div>
            <ul className="flex flex-col">
              {turn.files.map((file) => (
                <FileRow
                  key={file.path}
                  file={file}
                  shown={shown?.turnId === turn.turnId && shown.path === file.path}
                  onOpen={() => setShown(shown?.turnId === turn.turnId && shown.path === file.path ? null : { turnId: turn.turnId, path: file.path })}
                />
              ))}
            </ul>
            {shown?.turnId === turn.turnId ? <OpenedDiff key={shown.path} path={shown.path} turnId={turn.turnId} diff={changes.diff} /> : null}
          </li>
        ))}
      </ol>
    );
  }

  const question = asked === null ? "" : undoConfirmText(undoFiles(changes.turns, asked.turnId, asked.after), asked.after);
  return (
    <div ref={root} data-slot="changes-pane" className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto">
      <div role="group" aria-label="Changes view" data-slot="changes-mode" className="flex h-(--chrome-height) shrink-0 items-center gap-1 overflow-hidden whitespace-nowrap border-b px-2 [&_button]:h-(--chrome-control-height) [&_button]:shrink-0">
        {[
          [ChangesMode.Turns, "Turns"],
          [ChangesMode.Branch, "Branch"],
        ].map(([value, label]) => (
          <Button key={value} type="button" size="xs" variant={mode === value ? "secondary" : "outline"} data-slot="changes-mode-option" data-mode={value} aria-pressed={mode === value} onClick={() => setMode(value as ChangesMode)}>
            {label}
          </Button>
        ))}
      </div>
      {refusal === "" ? null : (
        <p data-slot="changes-conflict" role="alert" className="border-b px-2 py-1 text-xs text-destructive">
          {refusal}
        </p>
      )}
      {mode === ChangesMode.Branch && sessionId !== null ? <BranchPane key={sessionId} sessionId={sessionId} /> : body}
      <AlertDialog open={asked !== null} onOpenChange={(open) => (open ? undefined : setAsked(null))}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Undo changes?</AlertDialogTitle>
            <AlertDialogDescription data-slot="changes-undo-text">{question}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" data-slot="changes-undo-confirm" onClick={confirm}>
              Confirm undo
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
