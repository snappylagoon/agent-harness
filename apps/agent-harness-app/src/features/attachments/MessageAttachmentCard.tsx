import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { isAgentError } from "@agent-harness/client-sdk";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { formatBytes } from "../../lib/Format";
import { Link } from "../../router/Router";
import type { MessageAttachment } from "./MessageAttachments";

const PreviewKind = { Loading: "loading", Image: "image", Text: "text", File: "file", Unavailable: "unavailable" } as const;
type Preview = { readonly kind: typeof PreviewKind.Loading | typeof PreviewKind.File | typeof PreviewKind.Unavailable }
  | { readonly kind: typeof PreviewKind.Image; readonly url: string }
  | { readonly kind: typeof PreviewKind.Text; readonly text: string };

// Metadata uses the existing file invalidation owner. Bytes and object URLs belong to this mount alone.
// Loading -> image/text/file/unavailable; a changed file or retry starts loading again. Cleanup aborts
// pending reads, ignores late completions and revokes the previous URL before another file can appear.
export function MessageAttachmentCard({ attachment }: { readonly attachment: MessageAttachment }) {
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
      const image = /^image\/(png|jpeg|gif|webp|avif|bmp)$/i.test(mediaType);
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
  return (
    <div data-slot="message-attachment" data-file-id={fileId} className="flex min-w-0 max-w-full flex-col gap-2 rounded-lg border p-3 text-sm">
      <span className="break-all font-medium">{name}</span>
      {file.data === undefined ? null : <span className="text-xs text-muted-foreground">{file.data.mediaType} · {formatBytes(file.data.bytes)}</span>}
      {unavailable ? <p role="status">{missing ? "File deleted or unavailable." : "Preview unavailable."}</p> : preview.kind === PreviewKind.Loading ? <p role="status">Loading attachment…</p> : preview.kind === PreviewKind.Image ? (
        <img src={preview.url} alt={name} className="max-h-80 max-w-full rounded object-contain" onError={() => setPreview({ kind: PreviewKind.Unavailable })} />
      ) : preview.kind === PreviewKind.Text ? <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words text-xs">{preview.text}</pre> : null}
      {preview.kind === PreviewKind.Text && (file.data?.bytes ?? 0) > 4096 ? <span className="text-xs text-muted-foreground">Text preview (first 4 KB)</span> : null}
      {missing ? null : <Link to={`/files/${encodeURIComponent(fileId)}`} className="text-xs underline">Open file</Link>}
      {unavailable && !missing ? <button type="button" className="self-start text-xs underline" onClick={() => { setAttempt((value) => value + 1); void file.refetch(); }}>Retry preview</button> : null}
    </div>
  );
}
