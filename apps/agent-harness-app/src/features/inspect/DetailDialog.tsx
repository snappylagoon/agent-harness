import { CheckIcon, CopyIcon } from "lucide-react";
import { useState } from "react";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DocumentView, DocumentViewSwitch, YamlPreview } from "@/components/ui/document-view";
import { Tip } from "../sidebar/Tip";



export type DetailField = {
  readonly label: string;
  readonly value: ReactNode;
  readonly mono?: boolean;
  readonly copy?: boolean;
  readonly wide?: boolean;
};
export type DetailBlock = { readonly label: string; readonly text: string; readonly language?: string };

function CopyButton({ text, label }: { readonly text: string; readonly label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Tip label={copied ? `Copied ${label}` : `Copy ${label}`}>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={copied ? `Copied ${label}` : `Copy ${label}`}
        onClick={() => {
          void navigator.clipboard?.writeText(text).then(() => setCopied(true), () => undefined);
        }}
      >
        {copied ? <CheckIcon aria-hidden="true" /> : <CopyIcon aria-hidden="true" />}
      </Button>
    </Tip>
  );
}

function DetailBody({ fields, blocks }: { readonly fields: readonly DetailField[]; readonly blocks: readonly DetailBlock[] | undefined }) {
  return (
    <DialogBody data-slot="detail-body" className="space-y-4">
      <dl className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
        {fields.map((field) => (
          <div key={field.label} className={field.wide === true ? "min-w-0 sm:col-span-2" : "min-w-0"}>
            <dt className="text-xs text-muted-foreground">{field.label}</dt>
            <dd className={field.mono === true ? "flex items-start gap-1 font-mono text-xs break-all" : "text-sm break-words"}>
              <span className="min-w-0 flex-1">{field.value}</span>
              {field.copy === true && typeof field.value === "string" ? <CopyButton text={field.value} label={field.label} /> : null}
            </dd>
          </div>
        ))}
      </dl>
      {(blocks ?? []).map((block) => (
        <section key={block.label} aria-label={block.label} className="flex flex-col gap-1">
          <h3 className="text-sm font-medium">{block.label}</h3>
          <pre data-language={block.language} className="rounded-md border bg-muted/40 p-2 font-mono text-xs break-words whitespace-pre-wrap">{block.text}</pre>
        </section>
      ))}
    </DialogBody>
  );
}

export function DetailDialog({ open, onOpenChange, title, icon, description, badges, fields, blocks, actions, yaml }: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  readonly icon?: ReactNode;
  readonly description?: ReactNode;
  readonly badges?: ReactNode;
  readonly fields: readonly DetailField[];
  readonly blocks?: readonly DetailBlock[];
  readonly actions?: ReactNode;
  readonly yaml?: string;
}) {
  const [view, setView] = useState<DocumentView>(DocumentView.Form);
  return (
    <Dialog open={open} onOpenChange={(next) => {
      if (!next) setView(DocumentView.Form);
      onOpenChange(next);
    }}>
      <DialogContent scrollable showCloseButton={actions !== undefined} className="sm:max-w-2xl" data-slot="detail-dialog" data-document-dialog={yaml === undefined ? undefined : ""}>
        <DialogHeader>
          {icon === undefined ? <DialogTitle className="break-all">{title}</DialogTitle> : <div className="flex min-w-0 items-center gap-2">{icon}<DialogTitle className="min-w-0 break-all">{title}</DialogTitle></div>}
          {description === undefined ? null : <DialogDescription>{description}</DialogDescription>}
          {badges === undefined ? null : <div className="flex flex-wrap gap-1">{badges}</div>}
          {yaml === undefined ? null : <DocumentViewSwitch value={view} onChange={setView} />}
        </DialogHeader>
        {yaml !== undefined && view === DocumentView.Yaml ? <DialogBody><YamlPreview label="YAML of the row" text={yaml} /></DialogBody> : <DetailBody fields={fields} blocks={blocks} />}
        {actions === undefined ? <DialogFooter showCloseButton /> : <DialogFooter>{actions}</DialogFooter>}
      </DialogContent>
    </Dialog>
  );
}
