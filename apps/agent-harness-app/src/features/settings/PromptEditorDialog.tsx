import { useMutation } from "@tanstack/react-query";
import { PlusIcon } from "lucide-react";
import { useState } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Button } from "@/components/ui/button";
import { ChoiceSelect } from "@/components/ui/choice-select";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DocumentView, DocumentViewSwitch } from "@/components/ui/document-view";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";

import { useClient } from "../../client/ClientProvider";
import { messageOf } from "../../lib/Errors";
import { notifySuccess } from "../../lib/Toast";
import { ARGUMENT_TYPES, NEW_ARGUMENT, checkPrompt, checkPromptText, originOf, parsePrompt, serializePrompt } from "./PromptCommands";
import type { PromptArgumentForm, PromptCheck, PromptForm, PromptRow } from "./PromptCommands";


export function PromptCheckPanel({ check, shown }: { readonly check: PromptCheck; readonly shown: boolean }) {
  return (
    <>
      {shown && check.errors.length > 0 ? (
        <ul className="text-sm text-destructive" role="alert" aria-label="Problems in the prompt">
          {check.errors.map((one) => (
            <li key={one}>{one}</li>
          ))}
        </ul>
      ) : null}
      {check.warnings.length > 0 ? (
        <ul className="text-sm text-amber-700 dark:text-amber-400" role="status" aria-label="Notes on the prompt">
          {check.warnings.map((one) => (
            <li key={one}>{one}</li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

function ArgumentRows({ args, view, onChange }: { readonly args: readonly PromptArgumentForm[]; readonly view: boolean; readonly onChange: (next: PromptArgumentForm[]) => void }) {
  const set = (index: number, patch: Partial<PromptArgumentForm>): void => onChange(args.map((one, at) => (at === index ? { ...one, ...patch } : one)));
  return (
    <div className="flex flex-col gap-3" role="group" aria-label="Arguments">
      {args.length === 0 ? <p className="text-sm text-muted-foreground">No arguments. Whatever is typed after the name is $ARGUMENTS.</p> : null}
      {args.map((argument, index) => (
        <div key={index} className="flex flex-col gap-2 rounded-md border p-3" data-argument={index}>
          <div className="grid grid-cols-2 gap-2">
            <Input aria-label={`Argument ${index + 1} name`} placeholder="focus" value={argument.name} readOnly={view} onChange={(event) => set(index, { name: event.target.value })} />
            <ChoiceSelect aria-label={`Argument ${index + 1} type`} value={argument.type} disabled={view} options={ARGUMENT_TYPES.map((type) => ({ value: type, label: type }))} onChange={(type) => set(index, { type })} />
          </div>
          <Input aria-label={`Argument ${index + 1} description`} placeholder="What to give it" value={argument.description} readOnly={view} onChange={(event) => set(index, { description: event.target.value })} />
          {argument.type === "enum" ? <Input aria-label={`Argument ${index + 1} choices`} placeholder="Choices, separated by commas" value={argument.choices} readOnly={view} onChange={(event) => set(index, { choices: event.target.value })} /> : null}
          <div className="flex items-center justify-between gap-2">
            <Field orientation="horizontal" className="w-auto">
              <Switch id={`prompt-argument-${index}-required`} checked={argument.required} disabled={view} onCheckedChange={(checked) => set(index, { required: checked })} aria-label={`Argument ${index + 1} required`} />
              <FieldLabel htmlFor={`prompt-argument-${index}-required`}>Required</FieldLabel>
            </Field>
            {view ? null : (
              <Button type="button" size="sm" variant="ghost" aria-label={`Remove argument ${index + 1}`} onClick={() => onChange(args.filter((_, at) => at !== index))}>
                Remove
              </Button>
            )}
          </div>
        </div>
      ))}
      {view ? null : (
        <Button type="button" size="sm" variant="outline" className="w-fit" onClick={() => onChange([...args, { ...NEW_ARGUMENT }])}>
          <PlusIcon aria-hidden="true" data-icon="inline-start" />
          Add an argument
        </Button>
      )}
    </div>
  );
}

export type PromptEditorDialogProps = {
  readonly row: PromptRow | null;
  readonly view: boolean;
  readonly start: PromptForm;
  readonly startText: string | null;
  readonly onDuplicate: (form: PromptForm) => void;
  readonly onClose: () => void;
  readonly onSaved: (name: string) => void;
};

export function PromptEditorDialog({ row, view, start, startText, onDuplicate, onClose, onSaved }: PromptEditorDialogProps) {
  const client = useClient();
  const [mode, setMode] = useState<DocumentView>(startText === null ? DocumentView.Form : DocumentView.Yaml);
  const [form, setForm] = useState<PromptForm>(start);
  const [text, setText] = useState(startText ?? "");
  const [touched, setTouched] = useState(startText !== null || start.arguments.some((argument) => argument.required));
  const editingId = row !== null && row.canEdit ? row.id : undefined;
  const check = mode === "form" ? checkPrompt(form) : checkPromptText(text);
  const save = useMutation({
    mutationFn: async () => await client.userPrompts.save({ text: mode === "form" ? serializePrompt(form) : text, ...(editingId === undefined ? {} : { promptId: editingId }) }),
    onSuccess: (out) => {
      notifySuccess(`Saved !${out.prompt.name}.`);
      onSaved(out.prompt.name);
    },
  });
  const canSave = !view && !save.isPending && check.errors.length === 0;
  const edit = (patch: Partial<PromptForm>): void => {
    setTouched(true);
    setForm((now) => ({ ...now, ...patch }));
  };
  const show = (to: DocumentView): void => {
    if (to === DocumentView.Yaml) {
      setText(serializePrompt(form));
      setMode(to);
      return;
    }
    const parsed = parsePrompt(text);
    setTouched(true);
    if (parsed.form !== null && parsed.errors.length === 0) {
      setForm(parsed.form);
      setMode("form");
    }
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent scrollable data-document-dialog="" className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{row === null ? "New prompt" : view ? `!${row.name}` : `Edit !${row.name}`}</DialogTitle>
          <DialogDescription>
            {view
              ? `${row !== null && originOf(row) === "workspace" ? "It comes from a working folder: read it before you use it. " : ""}A prompt that is not your own cannot be edited. Duplicate it to make your own.`
              : "The form and the whole file are the same document. Reference it as !name (or /p:name) in the composer to include it as a pill."}
          </DialogDescription>
          <DocumentViewSwitch value={mode} disabled={save.isPending} onChange={show} />
        </DialogHeader>
        <DialogBody key={mode} className="space-y-4">
          {mode === "form" ? (
            <form
              aria-label="Prompt form"
              onSubmit={(event) => {
                event.preventDefault();
                if (canSave) {
                  save.mutate();
                }
              }}
            >
              <FieldGroup>
                <Field>
                  <FieldLabel htmlFor="prompt-name">Name</FieldLabel>
                  <Input id="prompt-name" value={form.name} readOnly={view} placeholder="review" onChange={(event) => edit({ name: event.target.value })} />
                  <FieldDescription>Lowercase words joined by - or _. Reference it as !name in the composer.</FieldDescription>
                </Field>
                <Field>
                  <FieldLabel htmlFor="prompt-description">Description</FieldLabel>
                  <Input id="prompt-description" value={form.description} readOnly={view} placeholder="What it is for" onChange={(event) => edit({ description: event.target.value })} />
                  <FieldDescription>One line. The composer's list shows it.</FieldDescription>
                </Field>
                <Field>
                  <FieldLabel>Arguments</FieldLabel>
                  <ArgumentRows args={form.arguments} view={view} onChange={(next) => edit({ arguments: next })} />
                </Field>
                <Field>
                  <FieldLabel htmlFor="prompt-hint">Argument hint</FieldLabel>
                  <Input id="prompt-hint" value={form.argumentHint} readOnly={view} placeholder="[focus]" onChange={(event) => edit({ argumentHint: event.target.value })} />
                  <FieldDescription>Shown after the name in the composer. Left empty, it is made from the arguments.</FieldDescription>
                </Field>
                <Field>
                  <FieldLabel htmlFor="prompt-body">Text</FieldLabel>
                  <Textarea id="prompt-body" rows={8} value={form.body} readOnly={view} onChange={(event) => edit({ body: event.target.value })} />
                  <FieldDescription>What is sent. $ARGUMENTS is everything typed after the name, $1 to $9 the words, $name a declared argument, $$ a dollar sign.</FieldDescription>
                </Field>
              </FieldGroup>
            </form>
          ) : (
            <Textarea
              aria-label="Prompt file"
              rows={14}
              className="min-h-0 max-h-[50dvh] resize-none font-mono text-xs [field-sizing:fixed]"
              spellCheck={false}
              value={text}
              readOnly={view}
              onChange={(event) => {
                setTouched(true);
                setText(event.target.value);
              }}
            />
          )}
          <PromptCheckPanel check={{ errors: [], warnings: check.warnings }} shown={false} />
          {save.isError ? <ProblemAlert message={messageOf(save.error)} /> : null}
        </DialogBody>
        <DialogFooter>
          {!view && touched && check.errors.length > 0 ? (
            <div className="mr-auto max-h-24 min-w-0 overflow-auto text-sm text-destructive">
              <strong>Cannot save this prompt yet.</strong>
              <PromptCheckPanel check={{ errors: check.errors, warnings: [] }} shown />
            </div>
          ) : null}
          {view ? (
            <Button type="button" onClick={() => onDuplicate(mode === "form" ? form : (parsePrompt(text).form ?? form))}>Duplicate to edit</Button>
          ) : (
            <Button type="button" disabled={!canSave} onClick={() => save.mutate()}>
              {save.isPending ? <Spinner className="mr-1 size-3.5" /> : null}
              Save prompt
            </Button>
          )}
          <Button type="button" variant="outline" onClick={onClose}>{view ? "Close" : "Cancel"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
