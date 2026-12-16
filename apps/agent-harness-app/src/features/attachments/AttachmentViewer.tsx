import { useEffect, useState } from "react";
import { DownloadIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useClient } from "../../client/ClientProvider";
import { formatBytes } from "../../lib/Format";
import { notifyError } from "../../lib/Toast";
import type { MessageAttachment } from "./MessageAttachments";

const ViewKind = { Image: "image", Pdf: "pdf", Other: "other" } as const;
type ViewKind = typeof ViewKind[keyof typeof ViewKind];

/** What the viewer shows a file as: `image` is true only for a raster type the card already vets, a PDF is embedded, anything else is a download. */
export function viewKindOf(mediaType: string, image: boolean): ViewKind {
  if (image) return ViewKind.Image;
  return mediaType.split(";", 1)[0]!.trim().toLowerCase() === "application/pdf" ? ViewKind.Pdf : ViewKind.Other;
}

/** A PDF or other file above this is not read into memory to be shown: the modal offers a download instead, read only on a click. */
export const VIEW_LIMIT_BYTES = 50 * 1024 * 1024;

type Loaded = { readonly state: "loading" } | { readonly state: "failed" } | { readonly state: "large" } | { readonly state: "ready"; readonly url: string };

/** Read a file and hand it to the browser as a download, then release the object URL. */
async function saveFile(client: ReturnType<typeof useClient>, fileId: string, name: string): Promise<void> {
  const blob = await (await client.files.read({ fileId })).blob();
  const url = URL.createObjectURL(new Blob([blob], { type: "application/octet-stream" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

// The bytes of a PDF or other file are read when the dialog opens and released when it closes (the object URL is revoked with the body).
// A PDF gets its own type so the browser's viewer shows it; anything else is an opaque download, never rendered, so a file cannot run in the page.
function ViewerBody({ attachment, mediaType, kind, imageUrl, bytes }: { readonly attachment: MessageAttachment; readonly mediaType: string; readonly kind: ViewKind; readonly imageUrl: string | null; readonly bytes: number | null }) {
  const client = useClient();
  const { fileId, name } = attachment;
  const [loaded, setLoaded] = useState<Loaded>(imageUrl !== null ? { state: "ready", url: imageUrl } : { state: "loading" });
  useEffect(() => {
    if (imageUrl !== null) { setLoaded({ state: "ready", url: imageUrl }); return; }
    const abort = new AbortController();
    let url: string | null = null;
    if (bytes !== null && bytes > VIEW_LIMIT_BYTES) { setLoaded({ state: "large" }); return; }
    setLoaded({ state: "loading" });
    void (async () => {
      try {
        const response = await client.files.read({ fileId }, { signal: abort.signal });
        // The metadata may be missing; the response's own length is the second check, before any body is read.
        if ((response.contentLength ?? 0) > VIEW_LIMIT_BYTES) {
          await response.body.cancel().catch(() => undefined);
          if (!abort.signal.aborted) setLoaded({ state: "large" });
          return;
        }
        const blob = await response.blob();
        if (abort.signal.aborted) return;
        url = URL.createObjectURL(new Blob([blob], { type: kind === ViewKind.Pdf ? "application/pdf" : kind === ViewKind.Image ? mediaType.split(";", 1)[0]!.trim().toLowerCase() : "application/octet-stream" }));
        setLoaded({ state: "ready", url });
      } catch {
        if (!abort.signal.aborted) setLoaded({ state: "failed" });
      }
    })();
    return () => {
      abort.abort();
      if (url !== null) URL.revokeObjectURL(url);
    };
  }, [client, fileId, kind, mediaType, imageUrl, bytes]);

  const [saving, setSaving] = useState(false);
  const save = () => {
    setSaving(true);
    saveFile(client, fileId, name).catch(notifyError).finally(() => setSaving(false));
  };
  const downloadLabel = bytes === null ? "Download" : `Download (${formatBytes(bytes)})`;

  if (loaded.state === "loading") return <p role="status" className="text-sm text-muted-foreground">Loading attachment…</p>;
  if (loaded.state === "failed") return <p role="status" className="text-sm text-destructive">The file could not be loaded.</p>;
  if (loaded.state === "large") {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">This file is too large to show here{bytes === null ? "" : ` (${formatBytes(bytes)})`}.</p>
        <Button variant="outline" disabled={saving} onClick={save}><DownloadIcon data-icon="inline-start" />{downloadLabel}</Button>
      </div>
    );
  }
  if (kind === ViewKind.Image) return <img src={loaded.url} alt={name} className="mx-auto max-h-[70dvh] max-w-full rounded object-contain" />;
  if (kind === ViewKind.Pdf) {
    // The embedded viewer depends on the webview (WebView2 has one, WebKit may not), so the download stays beside it.
    return (
      <div className="flex flex-col items-start gap-2">
        <iframe src={loaded.url} title={name} className="h-[70dvh] w-full rounded border" />
        <Button role="link" nativeButton={false} render={<a href={loaded.url} download={name} />} variant="outline" size="sm"><DownloadIcon data-icon="inline-start" />Download</Button>
      </div>
    );
  }
  return (
    <div className="flex flex-col items-start gap-3">
      <p className="text-sm text-muted-foreground">This type of file cannot be shown here{bytes === null ? "" : ` (${formatBytes(bytes)})`}.</p>
      <Button role="link" nativeButton={false} render={<a href={loaded.url} download={name} />} variant="outline"><DownloadIcon data-icon="inline-start" />Download</Button>
    </div>
  );
}

/** A modal that shows one attached file: an image, a PDF, or a download for any other type. Esc, the overlay and the close button close it. */
export function AttachmentViewer({ attachment, mediaType, kind, imageUrl, bytes, open, onOpenChange }: {
  readonly attachment: MessageAttachment;
  readonly mediaType: string;
  readonly kind: ViewKind;
  /** The decoded image the card already holds, for an image; the viewer reads the file itself otherwise. */
  readonly imageUrl: string | null;
  readonly bytes: number | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col overflow-auto sm:max-w-4xl">
        <DialogHeader className="pr-8">
          <DialogTitle className="break-all">{attachment.name}</DialogTitle>
          <DialogDescription>{mediaType}</DialogDescription>
        </DialogHeader>
        <ViewerBody attachment={attachment} mediaType={mediaType} kind={kind} imageUrl={kind === ViewKind.Image ? imageUrl : null} bytes={bytes} />
      </DialogContent>
    </Dialog>
  );
}
