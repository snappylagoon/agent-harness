import { Button } from "./button";

export const DocumentView = { Form: "form", Yaml: "yaml" } as const;
export type DocumentView = (typeof DocumentView)[keyof typeof DocumentView];

export function DocumentViewSwitch({ value, onChange, disabled, formAvailable = true }: {
  readonly value: DocumentView;
  readonly onChange: (view: DocumentView) => void;
  readonly disabled?: boolean;
  readonly formAvailable?: boolean;
}) {
  return (
    <div className="flex gap-2" role="group" aria-label="Editor view">
      {Object.values(DocumentView).map((view) => (
        <Button key={view} type="button" size="sm" variant={value === view ? "default" : "outline"} aria-pressed={value === view} disabled={disabled || (view === DocumentView.Form && !formAvailable)} onClick={() => { if (view !== value) onChange(view); }}>
          {view === DocumentView.Form ? "Form" : "YAML"}
        </Button>
      ))}
    </div>
  );
}

export function YamlPreview({ label, text }: { readonly label: string; readonly text: string }) {
  return <pre aria-label={label} tabIndex={0} className="min-w-0 overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">{text}</pre>;
}
