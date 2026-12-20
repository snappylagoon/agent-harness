import { CheckIcon, CopyIcon } from "lucide-react";
import { useState } from "react";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

import { useFadeScroll } from "../../lib/useFadeScroll";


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
  );
}

function DetailBody({ fields, blocks }: { readonly fields: readonly DetailField[]; readonly blocks: readonly DetailBlock[] | undefined }) {
  const fade = useFadeScroll();
  return (
    <div
      ref={fade.ref}
      data-slot="detail-body"
      {...fade.attributes}
      onScroll={fade.onScroll}
      style={fade.style}
      className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto"
    >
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
    </div>
  );
}

export function DetailDialog({ open, onOpenChange, title, icon, description, badges, fields, blocks, actions }: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  readonly icon?: ReactNode;
  readonly description?: ReactNode;
  readonly badges?: ReactNode;
  readonly fields: readonly DetailField[];
  readonly blocks?: readonly DetailBlock[];
  readonly actions?: ReactNode;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] flex-col gap-3 sm:max-w-2xl" data-slot="detail-dialog">
        <DialogHeader className="shrink-0 pr-8">
          {icon === undefined ? <DialogTitle className="break-all">{title}</DialogTitle> : <div className="flex min-w-0 items-center gap-2">{icon}<DialogTitle className="min-w-0 break-all">{title}</DialogTitle></div>}
          {description === undefined ? null : <DialogDescription>{description}</DialogDescription>}
          {badges === undefined ? null : <div className="flex flex-wrap gap-1">{badges}</div>}
        </DialogHeader>
        <DetailBody fields={fields} blocks={blocks} />
        {actions === undefined ? null : <div className="flex shrink-0 flex-wrap justify-end gap-2">{actions}</div>}
      </DialogContent>
    </Dialog>
  );
}
