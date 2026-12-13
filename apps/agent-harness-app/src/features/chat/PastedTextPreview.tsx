import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";

export const PreviewKind = { Closed: "closed", Text: "text" } as const;
export type Preview = { readonly kind: typeof PreviewKind.Closed } | { readonly kind: typeof PreviewKind.Text; readonly file: File };

export function PastedTextPreview({ name, text, onClose, onMove }: { readonly name: string; readonly text: string; readonly onClose: () => void; readonly onMove: () => void }) {
  return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent className="sm:max-w-2xl" data-pasted-text-preview>
      <DialogHeader>
        <DialogTitle>{name}</DialogTitle>
        <DialogDescription>Pasted text. Uploads when sent. The model receives at most 100,000 characters, or its lower text limit; the full file stays available.</DialogDescription>
      </DialogHeader>
      <Textarea aria-label="Pasted text preview" readOnly value={text} rows={16} />
      <DialogFooter><Button type="button" onClick={onMove}>Move into message</Button></DialogFooter>
    </DialogContent>
  </Dialog>;
}
