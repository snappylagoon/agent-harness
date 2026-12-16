import { useLocalization } from "@agent-harness/i18n/react";
import { XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { reconcileUrls } from "./AttachmentPreviewState";

type Chip = { readonly id: string; readonly file: File };

/**
 * The object URLs of the image attachments of the composer. A URL is made when an image joins the row and revoked when it leaves
 * it or when the composer unmounts (AttachmentPreviewState `reconcileUrls`).
 */
export function useAttachmentUrls(chips: readonly Chip[]): ReadonlyMap<string, string> {
  const owned = useRef<ReadonlyMap<string, string>>(new Map());
  const [urls, setUrls] = useState<ReadonlyMap<string, string>>(owned.current);
  useEffect(() => {
    owned.current = reconcileUrls(owned.current, chips, (chip) => URL.createObjectURL(chip.file), (url) => URL.revokeObjectURL(url));
    setUrls(owned.current);
  }, [chips.map((chip) => chip.id).join("\n")]);
  useEffect(() => () => {
    for (const url of owned.current.values()) URL.revokeObjectURL(url);
    owned.current = new Map();
  }, []);
  return urls;
}

/** A 60 px square preview of an image attachment: the number in the message at the bottom left, a round remove button on the top right corner. */
export function AttachmentThumbnail({ name, url, index, onRemove }: { readonly name: string; readonly url: string; readonly index: number; readonly onRemove: () => void }) {
  const { engine } = useLocalization();
  return (
    <div data-slot="attachment-thumbnail" data-file={name} className="relative size-15 flex-none snap-start">
      <img src={url} alt={name} title={name} className="size-full rounded-lg border border-border object-cover" />
      <span data-slot="attachment-thumbnail-index" className="absolute bottom-1 left-1 rounded bg-background/80 px-1 text-[10px] leading-4 text-foreground">#{index}</span>
      <button
        type="button"
        aria-label={engine.t("app.composer.removeAttachment", { name })}
        className="absolute -right-1.5 -top-1.5 flex size-6 items-center justify-center rounded-full border border-border bg-background text-foreground shadow-sm outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50"
        onClick={onRemove}
      >
        <XIcon className="size-3" />
      </button>
    </div>
  );
}
