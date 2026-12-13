import { useQuery } from "@tanstack/react-query";
import { CheckIcon, CopyIcon, DownloadIcon } from "lucide-react";
import { useState } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";

import { useClient } from "../../client/ClientProvider";
import { messageOf } from "../../lib/Errors";
import { useCopied } from "../../lib/UseCopied";

// Export of a skill (docs/MARKETPLACE.md, "Sharing a skill"): a zip of its folder to send to someone, or the inline form an agent file carries (YAML to paste
// under `skills:`). The engine builds both (`skills.export`); a secret reference that belongs to this machine has become a placeholder name.

type Format = "zip" | "inline";

/** The bytes of a base64 text. */
export function bytesOfBase64(text: string): Uint8Array {
  const raw = atob(text);
  return Uint8Array.from(raw, (char) => char.charCodeAt(0));
}

function saveAs(name: string, data: BlobPart, type: string): void {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

export function SkillExportDialog({ name, onClose }: { name: string; onClose: () => void }) {
  const client = useClient();
  const [format, setFormat] = useState<Format>("zip");
  const { copied, copy } = useCopied();
  const out = useQuery({ queryKey: ["skills", "export", name, format], queryFn: async () => await client.skills.export({ name, format }), retry: false });
  const download = (): void => {
    if (out.data === undefined) {
      return;
    }
    if (out.data.data !== null) {
      saveAs(out.data.fileName, bytesOfBase64(out.data.data) as BlobPart, "application/zip");
    } else {
      saveAs(out.data.fileName, out.data.text ?? "", "application/yaml");
    }
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Export {name}</DialogTitle>
          <DialogDescription>A zip of the skill's folder, or its inline form to paste under skills: in an agent file. Secret references that belong to this machine become placeholder names.</DialogDescription>
        </DialogHeader>
        <div className="flex gap-2" role="group" aria-label="Export format">
          <Button type="button" variant={format === "zip" ? "default" : "outline"} aria-pressed={format === "zip"} onClick={() => setFormat("zip")}>Zip</Button>
          <Button type="button" variant={format === "inline" ? "default" : "outline"} aria-pressed={format === "inline"} onClick={() => setFormat("inline")}>Inline form</Button>
        </div>
        {out.isError ? <ProblemAlert message={messageOf(out.error)} /> : null}
        {out.isPending ? <Spinner className="size-4" /> : null}
        {out.data === undefined ? null : out.data.text !== null ? (
          <Textarea aria-label="Inline form" className="min-h-48 font-mono text-xs" readOnly spellCheck={false} value={out.data.text} />
        ) : (
          <p className="text-sm text-muted-foreground" role="status">{out.data.fileName} is ready to download.</p>
        )}
        <DialogFooter>
          {out.data?.text == null ? null : (
            <Button type="button" onClick={() => void copy(out.data?.text ?? "")}>
              {copied ? <CheckIcon aria-hidden="true" data-icon="inline-start" /> : <CopyIcon aria-hidden="true" data-icon="inline-start" />}
              {copied ? "Copied" : "Copy"}
            </Button>
          )}
          <Button type="button" variant="outline" disabled={out.data === undefined} onClick={download}>
            <DownloadIcon aria-hidden="true" data-icon="inline-start" />
            Download
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
