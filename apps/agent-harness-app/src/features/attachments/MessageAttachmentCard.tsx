import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { isAgentError } from "@agent-harness/client-sdk";
import { ImageIcon, PaperclipIcon } from "lucide-react";

import { Attachment, AttachmentContent, AttachmentDescription, AttachmentMedia, AttachmentTitle } from "@/components/ui/attachment";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { formatBytes } from "../../lib/Format";
import { Link } from "../../router/Router";
import type { MessageAttachment } from "./MessageAttachments";

const PreviewKind = { Loading: "loading", Image: "image", Text: "text", File: "file", Unavailable: "unavailable" } as const;
type Preview = { readonly kind: typeof PreviewKind.Loading | typeof PreviewKind.File | typeof PreviewKind.Unavailable }
  | { readonly kind: typeof PreviewKind.Image; readonly url: string }
  | { readonly kind: typeof PreviewKind.Text; readonly text: string };

/** Where a message shows its attachments: in the transcript's top row (one item per file) or in a message's own body (a card). */
export type AttachmentPresentation = "row" | "card";

/** A raster type the browser may decode on its own; never svg, which could run script. */
const rasterOf = (mediaType: string): boolean => /^image\/(png|jpeg|gif|webp|avif|bmp)$/i.test(mediaType.split(";", 1)[0]!.trim().toLowerCase());

// Metadata uses the existing file invalidation owner. Bytes and object URLs belong to this mount alone.
// Loading -> image/text/file/unavailable; a changed file or retry starts loading again. Cleanup aborts
// pending reads, ignores late completions and revokes the previous URL before another file can appear.
// `presentation` only chooses what the same state looks like: a square thumbnail in the transcript's attachment row, a card otherwise.
export function MessageAttachmentCard({ attachment, presentation = "card" }: { readonly attachment: MessageAttachment; readonly presentation?: AttachmentPresentation }) {
  const client = useClient();
  const { fileId, name } = attachment;
  const file = useQuery({ queryKey: keys.files.get(fileId), queryFn: ({ signal }) => client.files.get({ fileId }, { signal }) });
  const [preview, setPreview] = useState<Preview>({ kind: PreviewKind.Loading });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    let url: string | null = null;
    setPreview({ kind: PreviewKind.Loading });
    if (file.data !== undefined && !file.isError) {
      // Browser previews have their own format policy; unfamiliar metadata still gets a file card.
      const mediaType = file.data.mediaType.split(";", 1)[0]!.trim().toLowerCase();
      const image = rasterOf(mediaType);
      const text = /^text\//.test(mediaType) || /^application\/(json|xml|yaml|x-yaml|rtf)$/.test(mediaType);
      if (!image && !text) setPreview({ kind: PreviewKind.File });
      else void (async () => {
        try {
          const download = await client.files.read({ fileId }, { signal: abort.signal, ...(text ? { range: "bytes=0-4095" } : {}) });
          if (text) {
            const value = await download.text();
            if (!abort.signal.aborted) setPreview({ kind: PreviewKind.Text, text: value.slice(0, 4096) });
          } else {
            const blob = await download.blob();
            if (!abort.signal.aborted) {
              // Force the verified raster type; never let a file execute HTML or SVG in the page.
              url = URL.createObjectURL(new Blob([blob], { type: mediaType }));
              setPreview({ kind: PreviewKind.Image, url });
            }
          }
        } catch {
          if (!abort.signal.aborted) setPreview({ kind: PreviewKind.Unavailable });
        }
      })();
    }
    return () => {
      abort.abort();
      if (url !== null) URL.revokeObjectURL(url);
    };
  }, [client, fileId, file.data, file.isError, attempt]);

  const missing = file.isError && isAgentError(file.error) && file.error.code === AiErrorCode.FileNotFound;
  const unavailable = file.isError || preview.kind === PreviewKind.Unavailable;
  const status = missing ? "File deleted or unavailable." : "Preview unavailable.";
  const retry = <button type="button" className="text-xs underline" onClick={() => { setAttempt((value) => value + 1); void file.refetch(); }}>Retry preview</button>;
  const openFile = missing ? null : <Link to={`/files/${encodeURIComponent(fileId)}`} className="text-xs underline">Open file</Link>;
  // An image the browser can show is a square thumbnail with no card chrome; anything else (a document, or an image that turned out
  // unavailable) is the shadcn Attachment at the smallest size, with its state text in place of the metadata.
  if (presentation === "row") {
    if (preview.kind === PreviewKind.Image) {
      return (
        <div data-slot="message-attachment" data-file-id={fileId} data-presentation="thumbnail" className="flex min-w-0 flex-col items-center gap-1">
          <img src={preview.url} alt={name} className="size-12 rounded-md border object-cover" onError={() => setPreview({ kind: PreviewKind.Unavailable })} />
          {openFile}
        </div>
      );
    }
    const image = rasterOf(file.data?.mediaType ?? attachment.mediaType);
    return (
      <div data-slot="message-attachment" data-file-id={fileId} data-presentation="file" className="flex min-w-0 max-w-full flex-col gap-1 text-xs">
        <Attachment size="xs" state={unavailable ? "error" : "done"}>
          <AttachmentMedia>{image ? <ImageIcon /> : <PaperclipIcon />}</AttachmentMedia>
          <AttachmentContent>
            <AttachmentTitle title={name}>{name}</AttachmentTitle>
            <AttachmentDescription title={unavailable || file.data !== undefined ? undefined : attachment.mediaType}>
              {unavailable ? status : preview.kind === PreviewKind.Loading ? "Loading attachment…" : file.data === undefined ? attachment.mediaType : `${file.data.mediaType} · ${formatBytes(file.data.bytes)}`}
            </AttachmentDescription>
          </AttachmentContent>
        </Attachment>
        {preview.kind === PreviewKind.Text ? <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words text-xs">{preview.text}</pre> : null}
        {preview.kind === PreviewKind.Text && (file.data?.bytes ?? 0) > 4096 ? <span className="text-muted-foreground">Text preview (first 4 KB)</span> : null}
        {openFile}
        {unavailable && !missing ? retry : null}
      </div>
    );
  }
  return (
    <div data-slot="message-attachment" data-file-id={fileId} className="flex min-w-0 max-w-full flex-col gap-2 rounded-lg border p-3 text-sm">
      <span className="break-all font-medium">{name}</span>
      {file.data === undefined ? null : <span className="text-xs text-muted-foreground">{file.data.mediaType} · {formatBytes(file.data.bytes)}</span>}
      {unavailable ? <p role="status">{status}</p> : preview.kind === PreviewKind.Loading ? <p role="status">Loading attachment…</p> : preview.kind === PreviewKind.Image ? (
        <img src={preview.url} alt={name} className="max-h-80 max-w-full rounded object-contain" onError={() => setPreview({ kind: PreviewKind.Unavailable })} />
      ) : preview.kind === PreviewKind.Text ? <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words text-xs">{preview.text}</pre> : null}
      {preview.kind === PreviewKind.Text && (file.data?.bytes ?? 0) > 4096 ? <span className="text-xs text-muted-foreground">Text preview (first 4 KB)</span> : null}
      {openFile}
      {unavailable && !missing ? retry : null}
    </div>
  );
}
