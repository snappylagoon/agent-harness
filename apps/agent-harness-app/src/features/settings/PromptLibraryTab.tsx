import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckIcon, CopyIcon, DownloadIcon, PlusIcon, UploadIcon } from "lucide-react";
import { useState } from "react";

import { isAgentError } from "@agent-harness/client-sdk";

import { ProblemAlert } from "@/components/ProblemAlert";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { notifySuccess } from "../../lib/Toast";
import { useCopied } from "../../lib/UseCopied";
import { native } from "../../native/Native";
import { CollectionToolbar, FilterGroup, useCollectionView } from "./CollectionToolbar";
import { ARGUMENT_TYPES, NEW_ARGUMENT, NEW_PROMPT, ORIGIN_FILTERS, checkPrompt, checkPromptText, duplicateOf, originLabel, originOf, parsePrompt, promptsOf, serializePrompt, visiblePrompts } from "./PromptCommands";
import type { ArgumentType, OriginFilter, PromptArgumentForm, PromptCheck, PromptForm, PromptRow } from "./PromptCommands";
import { CollectionCard, CollectionGrid } from "./CollectionGrid";
import { ScrollPages } from "./ScrollPages";

// The Prompts tab of the settings screen (docs/APP.md, "Prompts"): the person's own reusable prompts, the prompt commands that run as `/name` in the composer.
// <search> <list or grid> <Import> <New prompt>, then the prompts with where each comes from (Mine, Shipped, Workspace) as a badge and an Origin filter. A
// prompt of the person's own opens in the editor (a form next to the whole file); a shipped or a working folder's opens read-only, with "Duplicate to edit"
// (a copy under a free name). Export gives the file to copy or download; Import reads a file from a text box or a file input and shows its text before
// anything is written. The editor's check is the app's reading of the host's rules; what the host refuses is shown under the editor.

const refreshKey = ["commands"] as const;

/** A host with no folder for the person's commands answers 501: the tab says so, not that something failed. */
const notConfigured = (error: unknown): boolean => isAgentError(error) && error.status === 501;

function Badges({ row }: { row: PromptRow }) {
  const origin = originOf(row);
  return (
    <span className="flex flex-wrap gap-1">
      <Badge variant={origin === "mine" ? "default" : "outline"} data-slot="prompt-origin" title={origin === "workspace" ? "From a working folder: read it before you run it" : undefined}>{originLabel(row)}</Badge>
      {row.standing === "active" ? null : <Badge variant="outline" className="border-amber-600 text-amber-700 dark:border-amber-400 dark:text-amber-400">{row.standing === "colliding" ? "Same name as another" : "Shadowed"}</Badge>}
    </span>
  );
}

type Act = {
  readonly open: (row: PromptRow) => void;
  readonly duplicate: (row: PromptRow) => void;
  readonly exportIt: (row: PromptRow) => void;
  readonly remove: (row: PromptRow) => void;
};

function Actions({ row, act, busy }: { row: PromptRow; act: Act; busy: boolean }) {
  return (
    <span className="flex flex-wrap items-center gap-2">
      <Button type="button" size="sm" variant="outline" aria-label={`${row.canEdit ? "Edit" : "View"} ${row.name}`} onClick={() => act.open(row)}>
        {row.canEdit ? "Edit" : "View"}
      </Button>
      {row.canEdit ? null : (
        <Button type="button" size="sm" variant="ghost" aria-label={`Duplicate ${row.name} to edit`} onClick={() => act.duplicate(row)}>
          Duplicate to edit
        </Button>
      )}
      <Button type="button" size="sm" variant="ghost" aria-label={`Export ${row.name}`} onClick={() => act.exportIt(row)}>
        Export
      </Button>
      {row.canEdit ? (
        <AlertDialog>
          <AlertDialogTrigger render={<Button type="button" size="sm" variant="ghost" disabled={busy} aria-label={`Delete ${row.name}`} />}>Delete</AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete /{row.name}?</AlertDialogTitle>
              <AlertDialogDescription>Its file is removed, and /{row.name} no longer runs. Export it first to keep it.</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Keep it</AlertDialogCancel>
              <AlertDialogAction onClick={() => act.remove(row)}>Delete</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}
    </span>
  );
}

/** The name as the one tab stop of its row or card: Enter opens the same editor or view as the Edit or View button, as a click on the rest of the row does. */
function NameButton({ row, act }: { row: PromptRow; act: Act }) {
  return (
    <button type="button" className="text-left font-mono text-sm font-medium hover:underline focus-visible:underline focus-visible:outline-none" onClick={() => act.open(row)}>
      /{row.name}
    </button>
  );
}

function PromptsTable({ rows, act, acting }: { rows: readonly PromptRow[]; act: Act; acting: string | null }) {
  return (
    <Table aria-label="Prompts list">
      <TableHeader>
        <TableRow>
          <TableHead>Prompt</TableHead>
          <TableHead>Description</TableHead>
          <TableHead className="text-right">Actions</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.id} data-command={row.name} onActivate={() => act.open(row)}>
            <TableCell className="align-top">
              <NameButton row={row} act={act} />
              <div className="mt-1"><Badges row={row} /></div>
            </TableCell>
            <TableCell className="max-w-96 align-top whitespace-normal text-muted-foreground">
              {row.description}
              {row.argumentHint === "" ? null : <div className="mt-1 font-mono text-xs">{row.argumentHint}</div>}
            </TableCell>
            <TableCell className="text-right align-top"><span className="inline-flex"><Actions row={row} act={act} busy={acting === row.id} /></span></TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function PromptsGrid({ rows, act, acting }: { rows: readonly PromptRow[]; act: Act; acting: string | null }) {
  return (
    <CollectionGrid aria-label="Prompts grid">
      {rows.map((row) => (
        <CollectionCard key={row.id} data-command={row.name} onActivate={() => act.open(row)}>
          <NameButton row={row} act={act} />
          <Badges row={row} />
          <p className="text-sm text-muted-foreground">{row.description}</p>
          {row.argumentHint === "" ? null : <p className="font-mono text-xs text-muted-foreground">{row.argumentHint}</p>}
          <div className="mt-auto pt-1"><Actions row={row} act={act} busy={acting === row.id} /></div>
        </CollectionCard>
      ))}
    </CollectionGrid>
  );
}

/** What the check says about a prompt: what keeps it from being saved, and what is allowed and probably not meant. */
function CheckPanel({ check, shown }: { check: PromptCheck; shown: boolean }) {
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

function ArgumentRows({ args, view, onChange }: { args: readonly PromptArgumentForm[]; view: boolean; onChange: (next: PromptArgumentForm[]) => void }) {
  const set = (index: number, patch: Partial<PromptArgumentForm>): void => onChange(args.map((one, at) => (at === index ? { ...one, ...patch } : one)));
  return (
    <div className="flex flex-col gap-3" role="group" aria-label="Arguments">
      {args.length === 0 ? <p className="text-sm text-muted-foreground">No arguments. Whatever is typed after the name is $ARGUMENTS.</p> : null}
      {args.map((argument, index) => (
        <div key={index} className="flex flex-col gap-2 rounded-md border p-3" data-argument={index}>
          <div className="grid grid-cols-2 gap-2">
            <Input aria-label={`Argument ${index + 1} name`} placeholder="focus" value={argument.name} readOnly={view} onChange={(event) => set(index, { name: event.target.value })} />
            <NativeSelect aria-label={`Argument ${index + 1} type`} value={argument.type} disabled={view} onChange={(event) => set(index, { type: event.target.value as ArgumentType })}>
              {ARGUMENT_TYPES.map((type) => (
                <NativeSelectOption key={type} value={type}>{type}</NativeSelectOption>
              ))}
            </NativeSelect>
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

type EditorProps = {
  /** The prompt being edited or viewed; null for a new one. */
  readonly row: PromptRow | null;
  readonly view: boolean;
  readonly start: PromptForm;
  /** The file as it is, when it cannot be shown as a form (a refused file): the editor opens on the file. */
  readonly startText: string | null;
  readonly onDuplicate: (form: PromptForm) => void;
  readonly onClose: () => void;
  readonly onSaved: () => void;
};

/** The editor: a form and the whole file of the same document, one shown at a time (the file is the escape hatch: it can say what the form does not). */
function Editor({ row, view, start, startText, onDuplicate, onClose, onSaved }: EditorProps) {
  const client = useClient();
  const [mode, setMode] = useState<"form" | "text">(startText === null ? "form" : "text");
  const [form, setForm] = useState<PromptForm>(start);
  const [text, setText] = useState(startText ?? "");
  // what is wrong is said once the person has touched the editor (a new prompt starts empty), and at once for a file that opens as text
  const [touched, setTouched] = useState(startText !== null);
  const editingId = row !== null && row.canEdit ? row.id : undefined;
  const check = mode === "form" ? checkPrompt(form) : checkPromptText(text);
  const save = useMutation({
    mutationFn: async () => await client.commands.save({ text: mode === "form" ? serializePrompt(form) : text, ...(editingId === undefined ? {} : { commandId: editingId }) }),
    onSuccess: (out) => {
      notifySuccess(`Saved /${out.command.name}.`);
      onSaved();
    },
  });
  const edit = (patch: Partial<PromptForm>): void => {
    setTouched(true);
    setForm((now) => ({ ...now, ...patch }));
  };
  const show = (to: "form" | "text"): void => {
    if (to === mode) {
      return;
    }
    if (to === "text") {
      setText(serializePrompt(form));
      setMode("text");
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
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{row === null ? "New prompt" : view ? `/${row.name}` : `Edit /${row.name}`}</DialogTitle>
          <DialogDescription>
            {view
              ? `${row !== null && originOf(row) === "workspace" ? "It comes from a working folder: read it before you run it. " : ""}A prompt that is not your own cannot be edited. Duplicate it to make your own.`
              : "The form and the whole file are the same document. When you run /name in the composer, the text becomes your message."}
          </DialogDescription>
        </DialogHeader>
        <div className="flex gap-2" role="group" aria-label="Editor view">
          <Button type="button" size="sm" variant={mode === "form" ? "default" : "outline"} aria-pressed={mode === "form"} onClick={() => show("form")}>
            Form
          </Button>
          <Button type="button" size="sm" variant={mode === "text" ? "default" : "outline"} aria-pressed={mode === "text"} onClick={() => show("text")}>
            Whole file
          </Button>
        </div>
        {mode === "form" ? (
          <form
            aria-label="Prompt form"
            onSubmit={(event) => {
              event.preventDefault();
              if (check.errors.length === 0) {
                save.mutate();
              }
            }}
          >
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="prompt-name">Name</FieldLabel>
                <Input id="prompt-name" value={form.name} readOnly={view} placeholder="review" onChange={(event) => edit({ name: event.target.value })} />
                <FieldDescription>Lowercase words joined by - or _. You run it as /name.</FieldDescription>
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
            className="min-h-64 font-mono text-xs"
            spellCheck={false}
            value={text}
            readOnly={view}
            onChange={(event) => {
              setTouched(true);
              setText(event.target.value);
            }}
          />
        )}
        <CheckPanel check={check} shown={touched} />
        {save.isError ? <ProblemAlert message={messageOf(save.error)} /> : null}
        <DialogFooter>
          {view ? (
            <Button type="button" onClick={() => onDuplicate(mode === "form" ? form : (parsePrompt(text).form ?? form))}>Duplicate to edit</Button>
          ) : (
            <Button type="button" disabled={save.isPending || check.errors.length > 0} onClick={() => save.mutate()}>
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

/** What opening a prompt of the library means: change it, look at it, or start a copy of it. */
type Opening = "edit" | "view" | "copy";

/** Opens the editor on the file the host holds (a shipped or a working folder's too: for those it is the file they would be saved as). */
function EditorOf({ row, how, taken, onDuplicate, onClose, onSaved }: { row: PromptRow; how: Opening; taken: readonly string[]; onDuplicate: (form: PromptForm) => void; onClose: () => void; onSaved: () => void }) {
  const client = useClient();
  const detail = useQuery({ queryKey: keys.commands.file(row.id), queryFn: async () => (await client.commands.get({ commandId: row.id })).command, retry: false });
  if (detail.isError) {
    return (
      <Dialog open onOpenChange={onClose}>
        <DialogContent><ProblemAlert message={messageOf(detail.error)} /></DialogContent>
      </Dialog>
    );
  }
  if (detail.data === undefined) {
    return null;
  }
  const parsed = parsePrompt(detail.data.fileText);
  const readable = parsed.form !== null && parsed.errors.length === 0;
  const form = parsed.form ?? NEW_PROMPT;
  return (
    <Editor
      row={how === "copy" ? null : row}
      view={how === "view"}
      start={how === "copy" ? duplicateOf(form, taken) : form}
      startText={readable ? null : detail.data.fileText}
      onDuplicate={onDuplicate}
      onClose={onClose}
      onSaved={onSaved}
    />
  );
}

function ExportDialog({ row, onClose }: { row: PromptRow; onClose: () => void }) {
  const client = useClient();
  const { copied, copy } = useCopied();
  const out = useQuery({ queryKey: keys.commands.exported(row.id), queryFn: async () => await client.commands.export({ commandId: row.id }), retry: false });
  const download = (): void => {
    if (out.data === undefined) {
      return;
    }
    const url = URL.createObjectURL(new Blob([out.data.text], { type: "text/markdown" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = out.data.fileName;
    link.click();
    URL.revokeObjectURL(url);
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Export /{row.name}</DialogTitle>
          <DialogDescription>The text of its file, to share. Whoever imports it chooses the name it is saved under.</DialogDescription>
        </DialogHeader>
        {out.isError ? <ProblemAlert message={messageOf(out.error)} /> : null}
        {out.isPending ? <Spinner className="size-4" /> : null}
        {out.data === undefined ? null : <Textarea aria-label="Exported prompt" className="min-h-48 font-mono text-xs" readOnly spellCheck={false} value={out.data.text} />}
        <DialogFooter>
          <Button type="button" disabled={out.data === undefined} onClick={() => void copy(out.data?.text ?? "")}>
            {copied ? <CheckIcon aria-hidden="true" data-icon="inline-start" /> : <CopyIcon aria-hidden="true" data-icon="inline-start" />}
            {copied ? "Copied" : "Copy"}
          </Button>
          <Button type="button" variant="outline" disabled={out.data === undefined} onClick={download}>
            <DownloadIcon aria-hidden="true" data-icon="inline-start" />
            Download {out.data?.fileName ?? ""}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Import: the file from a text box or a file input; checked by the host, its text shown (it becomes the person's own message), written only when asked. */
function ImportDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const client = useClient();
  const [text, setText] = useState("");
  const check = useMutation({ mutationFn: async () => await client.commands.import({ text, save: false }) });
  const save = useMutation({
    mutationFn: async () => await client.commands.import({ text, save: true }),
    onSuccess: (out) => {
      notifySuccess(`Imported /${out.saved?.name ?? "the prompt"}.`);
      onSaved();
    },
  });
  const choose = async (): Promise<void> => {
    const [file] = await native.pickFiles();
    if (file instanceof File) {
      setText(await file.text());
      check.reset();
    }
  };
  const result = check.data;
  const notes = result?.valid === true ? checkPromptText(text).warnings : [];
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Import a prompt</DialogTitle>
          <DialogDescription>Paste the file of a prompt or choose it. It is checked first, and nothing is written until you save it. Read its text: it becomes your own message when you run it.</DialogDescription>
        </DialogHeader>
        <Textarea
          aria-label="Prompt file to import"
          className="min-h-40 font-mono text-xs"
          spellCheck={false}
          placeholder={"---\nname: my-prompt\ndescription: What it is for\n---\nThe text of the prompt."}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            check.reset();
          }}
        />
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" onClick={() => void choose()}>
            <UploadIcon aria-hidden="true" data-icon="inline-start" />
            Choose a file
          </Button>
          <Button type="button" disabled={text.trim() === "" || check.isPending} onClick={() => check.mutate()}>
            {check.isPending ? <Spinner className="mr-1 size-3.5" /> : null}
            Check
          </Button>
        </div>
        {check.isError ? <ProblemAlert message={messageOf(check.error)} /> : null}
        {result === undefined ? null : result.valid && result.preview !== null ? (
          <section aria-label="Import check" className="flex flex-col gap-3 text-sm">
            <p>
              <code className="font-mono font-medium">/{result.preview.name}</code>: {result.preview.description}
            </p>
            {result.preview.argumentHint === "" ? null : <p className="font-mono text-xs text-muted-foreground">{result.preview.argumentHint}</p>}
            {result.preview.arguments.length === 0 ? null : (
              <p className="text-muted-foreground">Arguments: {result.preview.arguments.map((argument) => `${argument.name}${argument.required ? " (required)" : ""}`).join(", ")}.</p>
            )}
            <Field>
              <FieldLabel htmlFor="prompt-import-text">Text of the prompt</FieldLabel>
              <Textarea id="prompt-import-text" aria-label="Text of the prompt" className="min-h-32 font-mono text-xs" readOnly spellCheck={false} value={result.preview.template} />
            </Field>
            {result.exists ? <p className="text-destructive" role="alert">A command named /{result.preview.name} already exists. Rename it in the file to import this one.</p> : null}
            <CheckPanel check={{ errors: [], warnings: notes }} shown={false} />
          </section>
        ) : (
          <ul className="text-sm text-destructive" role="alert" aria-label="Problems in the file">
            {result.errors.map((one) => (
              <li key={`${one.path}${one.message}`}>{one.path === "" ? one.message : `${one.path}: ${one.message}`}</li>
            ))}
          </ul>
        )}
        {save.isError ? <ProblemAlert message={messageOf(save.error)} /> : null}
        <DialogFooter>
          <Button type="button" disabled={result === undefined || !result.valid || result.exists || save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? <Spinner className="mr-1 size-3.5" /> : null}
            Save to my prompts
          </Button>
          <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type Dialogs =
  | { readonly kind: "none" }
  | { readonly kind: "new"; readonly start: PromptForm }
  | { readonly kind: "import" }
  | { readonly kind: "open"; readonly row: PromptRow; readonly how: Opening }
  | { readonly kind: "export"; readonly row: PromptRow };

export function PromptLibraryTab() {
  const client = useClient();
  const queries = useQueryClient();
  const [search, setSearch] = useState("");
  const [origin, setOrigin] = useState<OriginFilter>("all");
  const [view, setView] = useCollectionView("prompts");
  const [dialog, setDialog] = useState<Dialogs>({ kind: "none" });
  const [acting, setActing] = useState<string | null>(null);
  // every command is read (the names that are taken are the actions' too); the library shows the prompts among them
  const list = useQuery({ queryKey: keys.commands.library, queryFn: async () => (await client.commands.list({})).items, retry: false });
  // the composer's lists are under the same key prefix: a change shows there too
  const refresh = (): Promise<void> => queries.invalidateQueries({ queryKey: refreshKey });
  const remove = useMutation({
    mutationFn: async (row: PromptRow) => {
      setActing(row.id);
      return await client.commands.delete({ commandId: row.id });
    },
    onSuccess: () => notifySuccess("Prompt deleted."),
    onSettled: async () => {
      setActing(null);
      await refresh();
    },
  });
  const taken = (list.data ?? []).map((one) => one.name);
  const prompts = promptsOf(list.data ?? []);
  const shown = visiblePrompts(prompts, origin, search);
  const close = (): void => setDialog({ kind: "none" });
  const saved = (): void => {
    close();
    void refresh();
  };
  const act: Act = {
    open: (row) => setDialog({ kind: "open", row, how: row.canEdit ? "edit" : "view" }),
    duplicate: (row) => setDialog({ kind: "open", row, how: "copy" }),
    exportIt: (row) => setDialog({ kind: "export", row }),
    remove: (row) => remove.mutate(row),
  };
  const unavailable = list.isError && notConfigured(list.error);
  return (
    <section aria-label="Prompts">
      <CollectionToolbar
        noun="prompts"
        search={search}
        onSearch={setSearch}
        view={view}
        onView={setView}
        newLabel="New prompt"
        onNew={() => setDialog({ kind: "new", start: NEW_PROMPT })}
        newDisabled={unavailable}
        newHint="This engine keeps no prompts of yours"
        onRefresh={() => void refresh()}
        refreshing={list.isFetching}
        extra={
          <Button type="button" variant="outline" disabled={unavailable} onClick={() => setDialog({ kind: "import" })}>
            <UploadIcon aria-hidden="true" data-icon="inline-start" />
            Import
          </Button>
        }
        filters={<FilterGroup label="Origin" options={ORIGIN_FILTERS} value={origin} onChange={setOrigin} />}
      />
      {list.isError ? (
        unavailable ? (
          <ProblemAlert title="Prompts are not set up" message="This engine has no folder for your own prompts. Add the commands plugin with a user folder to its plugins file (docs/COMMANDS.md), then come back." />
        ) : (
          <ProblemAlert message={messageOf(list.error)} />
        )
      ) : null}
      {remove.isError ? <ProblemAlert message={messageOf(remove.error)} /> : null}
      {list.isPending ? <Spinner className="size-4" /> : null}
      {list.isSuccess ? (
        prompts.length === 0 ? (
          <p className="text-sm text-muted-foreground">No prompt yet. Use New prompt to write one, or Import to read one from a file.</p>
        ) : shown.length === 0 ? (
          <p className="text-sm text-muted-foreground">No prompt matches{search.trim() === "" ? " this filter" : ` “${search.trim()}”`}.</p>
        ) : (
          <ScrollPages items={shown} resetKey={`${search}\n${origin}`}>
            {(visible) => (view === "list" ? <PromptsTable rows={visible} act={act} acting={acting} /> : <PromptsGrid rows={visible} act={act} acting={acting} />)}
          </ScrollPages>
        )
      ) : null}
      {dialog.kind === "new" ? <Editor row={null} view={false} start={dialog.start} startText={null} onDuplicate={() => undefined} onClose={close} onSaved={saved} /> : null}
      {dialog.kind === "open" ? (
        <EditorOf row={dialog.row} how={dialog.how} taken={taken} onDuplicate={(form) => setDialog({ kind: "new", start: duplicateOf(form, taken) })} onClose={close} onSaved={saved} />
      ) : null}
      {dialog.kind === "export" ? <ExportDialog row={dialog.row} onClose={close} /> : null}
      {dialog.kind === "import" ? <ImportDialog onClose={close} onSaved={saved} /> : null}
    </section>
  );
}
