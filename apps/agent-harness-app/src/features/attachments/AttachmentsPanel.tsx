import { useMutation, useQueryClient } from "@tanstack/react-query";
import { TrashIcon, UploadIcon } from "lucide-react";
import { FileKindIcon } from "../kinds/FileKindIcon";
import { useState } from "react";

import { LoadNotice } from "@/components/LoadNotice";
import { ProblemAlert } from "@/components/ProblemAlert";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from "@/components/ui/item";
import { Progress } from "@/components/ui/progress";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

import { useClient } from "../../client/ClientProvider";
import { loadState } from "../../client/LoadState";
import { keys } from "../../client/Query";
import { formatBytes, formatTime } from "../../lib/Format";
import { messageOf } from "../../lib/Errors";
import { notifyError, notifySuccess } from "../../lib/Toast";
import { native } from "../../native/Native";
import { Link, pathFor } from "../../router/Router";
import { FILE_ROUTE } from "../../screens/attachments/paths";
import { ingestOf } from "../files/Ingest";
import { UPLOAD_VARIANT } from "../files/Uploads";
import { useSessionFiles } from "./useSessionFiles";
import type { UploadQueue } from "./useUploadQueue";

// The files of one session: the drop zone, the upload queue and the table of files. The Attachments screen shows it for the session it picked,
// and the chat's attachments dialog for the chat's session (`embedded`: a file opens through `onOpenFile` inside the dialog, not as a page link).

function DeleteFile({ name, onConfirm }: { name: string; onConfirm: () => void }) {
  return (
    <AlertDialog>
      <AlertDialogTrigger render={<Button variant="ghost" size="sm" aria-label={`Delete ${name}`} />}>
        <TrashIcon data-icon="inline-start" />
        Delete
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {name}?</AlertDialogTitle>
          <AlertDialogDescription>The file and the text read from it are removed from the session. This cannot be undone.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep it</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onConfirm}>
            Delete for good
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export type AttachmentsPanelProps = {
  readonly sessionId: string | null;
  readonly queue: UploadQueue;
  readonly embedded?: boolean;
  /** Embedded only: open a file inside the dialog. */
  readonly onOpenFile?: (fileId: string) => void;
};

export function AttachmentsPanel({ sessionId, queue, embedded = false, onOpenFile }: AttachmentsPanelProps) {
  const client = useClient();
  const queries = useQueryClient();
  const [dragging, setDragging] = useState(false);
  const { list, files } = useSessionFiles(sessionId);
  const { uploads, progress, notice, upload } = queue;

  const remove = useMutation({
    mutationFn: (file: { id: string; name: string }) => client.files.delete({ fileId: file.id }),
    onSuccess: (_result, file) => {
      notifySuccess(`Deleted ${file.name}.`);
      return queries.invalidateQueries({ queryKey: keys.files.all });
    },
    onError: notifyError,
  });

  return (
    <div className="flex flex-col gap-4">
      <Empty
        className={`border data-[over=true]:border-primary data-[over=true]:bg-muted`}
        data-over={dragging ? "true" : "false"}
        role="group"
        aria-label="Drop files here"
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          void upload(Array.from(event.dataTransfer.files));
        }}
      >
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <UploadIcon />
          </EmptyMedia>
          <EmptyTitle>Drop files here to attach them to the session</EmptyTitle>
          <EmptyDescription>Text, documents and sheets are read so the model and the search can use them.</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button variant="outline" disabled={sessionId === null} onClick={() => void native.pickFiles().then((picked) => upload(picked))}>
            Choose files
          </Button>
        </EmptyContent>
      </Empty>
      {notice === null ? null : <ProblemAlert message={notice} />}

      {uploads.length === 0 ? null : (
        <section aria-label="Uploads" className="flex flex-col gap-2">
          <div className="flex items-center gap-3">
            <Progress className="flex-1" value={progress.percent} aria-label="Upload progress" />
            <span className="text-sm text-muted-foreground">{progress.finished} of {progress.total} sent</span>
            <Button variant="outline" size="sm" onClick={queue.clear}>
              Clear finished
            </Button>
          </div>
          <ItemGroup>
            {uploads.map((item) => (
              <Item key={item.id} role="listitem" size="xs" variant="outline" data-status={item.status}>
                <ItemMedia variant="icon">
                  <FileKindIcon path={item.name} />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{item.name}</ItemTitle>
                  <ItemDescription>{formatBytes(item.size)}</ItemDescription>
                  {item.error === null ? null : <span className="text-sm text-destructive">{item.error}</span>}
                </ItemContent>
                <ItemActions>
                  <Badge variant={UPLOAD_VARIANT[item.status]}>{item.status}</Badge>
                </ItemActions>
              </Item>
            ))}
          </ItemGroup>
        </section>
      )}

      <LoadNotice state={loadState(list)} error={list.error} emptyNow={files.length === 0} empty={<p className="text-sm text-muted-foreground">No files in this session yet.</p>} />
      {files.length === 0 ? null : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>File</TableHead>
              <TableHead>Size and type</TableHead>
              <TableHead>Attached</TableHead>
              <TableHead>State</TableHead>
              <TableHead className="w-0" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {files.map((file) => (
              <TableRow key={file.id} data-file={file.id}>
                <TableCell>
                  {embedded ? (
                    <button type="button" className="text-left font-medium underline-offset-4 hover:underline" onClick={() => onOpenFile?.(file.id)}>
                      {file.name}
                    </button>
                  ) : (
                    <Link to={pathFor(FILE_ROUTE, { id: file.id })} className="font-medium underline-offset-4 hover:underline">
                      {file.name}
                    </Link>
                  )}
                </TableCell>
                <TableCell className="text-muted-foreground">
                  {formatBytes(file.bytes)}, {file.mediaType}
                </TableCell>
                <TableCell className="text-muted-foreground">{formatTime(file.createdAt)}</TableCell>
                <TableCell>
                  <Badge variant={ingestOf(file.ingestState).tone}>
                    {ingestOf(file.ingestState).label}
                    {file.ingestState === "ready" ? `, ${file.unitCount} parts` : ""}
                    {file.ingestError === null ? "" : ` (${file.ingestError})`}
                  </Badge>
                </TableCell>
                <TableCell>
                  <DeleteFile name={file.name} onConfirm={() => remove.mutate({ id: file.id, name: file.name })} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  );
}
