import { LabelTargetKind } from "@agent-harness/protocol/Labels";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckIcon, CopyIcon, CopyPlusIcon, DownloadIcon, EyeIcon, PencilIcon, Trash2Icon, UploadIcon } from "lucide-react";
import { useState } from "react";

import { isAgentError } from "@agent-harness/client-sdk";

import { ProblemAlert } from "@/components/ProblemAlert";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { PillTabs } from "@/components/ui/pill-tabs";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { SettingsAction, SettingsTable } from "@/features/settings/SettingsTable";
import { Textarea } from "@/components/ui/textarea";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { notifySuccess } from "../../lib/Toast";
import { useCopied } from "../../lib/UseCopied";
import { native } from "../../native/Native";
import { CollectionToolbar, FilterGroup, useCollectionView } from "./CollectionToolbar";
import { NEW_PROMPT, ORIGIN_FILTERS, checkPromptText, duplicateOf, originLabel, originOf, parsePrompt, promptsOf, visiblePrompts } from "./PromptCommands";
import type { OriginFilter, PromptForm, PromptRow } from "./PromptCommands";
import { PromptCheckPanel, PromptEditorDialog } from "./PromptEditorDialog";
import { CollectionCard, CollectionGrid } from "./CollectionGrid";
import { ScrollPages } from "./ScrollPages";
import { PersonalityLibrary } from "../personalities/PersonalityLibrary";
import { LabelFilter, LabelsProvider, TargetLabels, useLabels } from "../labels/Labels";
import { searchTexts } from "./PromptCommands";


const refreshKey = ["userPrompts"] as const;

const notConfigured = (error: unknown): boolean => isAgentError(error) && error.status === 501;

function Badges({ row }: { row: PromptRow }) {
  const origin = originOf(row);
  return (
    <span className="flex flex-wrap gap-1">
      <TargetLabels catalogue targetId={row.id} name={row.name} />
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
      <SettingsAction icon={row.canEdit ? PencilIcon : EyeIcon} label={row.canEdit ? "Edit" : "View"} variant="outline" aria-label={`${row.canEdit ? "Edit" : "View"} ${row.name}`} onClick={() => act.open(row)} />
      {row.canEdit ? null : (
        <SettingsAction icon={CopyPlusIcon} label="Duplicate to edit" variant="ghost" aria-label={`Duplicate ${row.name} to edit`} onClick={() => act.duplicate(row)} />
      )}
      <SettingsAction icon={DownloadIcon} label="Export" variant="ghost" aria-label={`Export ${row.name}`} onClick={() => act.exportIt(row)} />
      {row.canEdit ? (
        <AlertDialog>
          <AlertDialogTrigger render={<SettingsAction icon={Trash2Icon} label="Delete" variant="ghost" disabled={busy} aria-label={`Delete ${row.name}`} />} />
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete !{row.name}?</AlertDialogTitle>
              <AlertDialogDescription>Its file is removed, and !{row.name} can no longer be used. Export it first to keep it.</AlertDialogDescription>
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

function NameButton({ row, act }: { row: PromptRow; act: Act }) {
  return (
    <button type="button" className="text-left font-mono text-sm font-medium hover:underline focus-visible:underline focus-visible:outline-none" onClick={() => act.open(row)}>
      !{row.name}
    </button>
  );
}

function PromptsTable({ rows, act, acting }: { rows: readonly PromptRow[]; act: Act; acting: string | null }) {
  return (
    <SettingsTable aria-label="Prompts list" columns={["33%", "auto", "7rem"]} actions minWidth={34}>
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
            <TableCell><Actions row={row} act={act} busy={acting === row.id} /></TableCell>
          </TableRow>
        ))}
      </TableBody>
    </SettingsTable>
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

type Opening = "edit" | "view" | "copy";

function EditorOf({ row, how, taken, onDuplicate, onClose, onSaved }: { row: PromptRow; how: Opening; taken: readonly string[]; onDuplicate: (form: PromptForm) => void; onClose: () => void; onSaved: () => void }) {
  const client = useClient();
  const detail = useQuery({ queryKey: keys.userPrompts.file(row.id), queryFn: async () => (await client.userPrompts.get({ promptId: row.id })).prompt, retry: false });
  if (detail.isError) {
    return (
      <Dialog open onOpenChange={onClose}>
        <DialogContent scrollable showCloseButton={false}>
          <DialogHeader><DialogTitle>Could not load the prompt</DialogTitle></DialogHeader>
          <DialogBody><ProblemAlert message={messageOf(detail.error)} /></DialogBody>
          <DialogFooter showCloseButton />
        </DialogContent>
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
    <PromptEditorDialog
      row={how === "copy" ? null : row}
      view={how === "view"}
      start={how === "copy" ? duplicateOf(form, taken) : form}
      startText={readable ? null : detail.data.fileText}
      onDuplicate={onDuplicate}
      onClose={onClose}
      onSaved={() => onSaved()}
    />
  );
}

function ExportDialog({ row, onClose }: { row: PromptRow; onClose: () => void }) {
  const client = useClient();
  const { copied, copy } = useCopied();
  const out = useQuery({ queryKey: keys.userPrompts.exported(row.id), queryFn: async () => await client.userPrompts.export({ promptId: row.id }), retry: false });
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
      <DialogContent scrollable className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Export !{row.name}</DialogTitle>
          <DialogDescription>The text of its file, to share. Whoever imports it chooses the name it is saved under.</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-4">
          {out.isError ? <ProblemAlert message={messageOf(out.error)} /> : null}
          {out.isPending ? <Spinner className="size-4" /> : null}
          {out.data === undefined ? null : <Textarea aria-label="Exported prompt" className="min-h-48 font-mono text-xs" readOnly spellCheck={false} value={out.data.text} />}
        </DialogBody>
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

function ImportDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const client = useClient();
  const [text, setText] = useState("");
  const check = useMutation({ mutationFn: async () => await client.userPrompts.import({ text, save: false }) });
  const save = useMutation({
    mutationFn: async () => await client.userPrompts.import({ text, save: true }),
    onSuccess: (out) => {
      notifySuccess(`Imported !${out.saved?.name ?? "the prompt"}.`);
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
      <DialogContent scrollable className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Import a prompt</DialogTitle>
          <DialogDescription>Paste the file of a prompt or choose it. It is checked first, and nothing is written until you save it. Read its text: it becomes your own message when you run it.</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-4">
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
                <code className="font-mono font-medium">!{result.preview.name}</code>: {result.preview.description}
              </p>
              {result.preview.argumentHint === "" ? null : <p className="font-mono text-xs text-muted-foreground">{result.preview.argumentHint}</p>}
              {result.preview.arguments.length === 0 ? null : (
                <p className="text-muted-foreground">Arguments: {result.preview.arguments.map((argument) => `${argument.name}${argument.required ? " (required)" : ""}`).join(", ")}.</p>
              )}
              <Field>
                <FieldLabel htmlFor="prompt-import-text">Text of the prompt</FieldLabel>
                <Textarea id="prompt-import-text" aria-label="Text of the prompt" className="min-h-32 font-mono text-xs" readOnly spellCheck={false} value={result.preview.template} />
              </Field>
              {result.exists ? <p className="text-destructive" role="alert">A prompt named !{result.preview.name} already exists. Rename it in the file to import this one.</p> : null}
              <PromptCheckPanel check={{ errors: [], warnings: notes }} shown={false} />
            </section>
          ) : (
            <ul className="text-sm text-destructive" role="alert" aria-label="Problems in the file">
              {result.errors.map((one) => (
                <li key={`${one.path}${one.message}`}>{one.path === "" ? one.message : `${one.path}: ${one.message}`}</li>
              ))}
            </ul>
          )}
          {save.isError ? <ProblemAlert message={messageOf(save.error)} /> : null}
        </DialogBody>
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

function CommandPromptLibrary() {
  const labels = useLabels(LabelTargetKind.Prompt);
  const client = useClient();
  const queries = useQueryClient();
  const [search, setSearch] = useState("");
  const [origin, setOrigin] = useState<OriginFilter>("all");
  const [view, setView] = useCollectionView("prompts");
  const [dialog, setDialog] = useState<Dialogs>({ kind: "none" });
  const [acting, setActing] = useState<string | null>(null);
  const list = useQuery({ queryKey: keys.userPrompts.library, queryFn: async () => (await client.userPrompts.list({})).items, retry: false });
  const refresh = (): Promise<void> => queries.invalidateQueries({ queryKey: refreshKey });
  const remove = useMutation({
    mutationFn: async (row: PromptRow) => {
      setActing(row.id);
      return await client.userPrompts.delete({ promptId: row.id });
    },
    onSuccess: () => notifySuccess("Prompt deleted."),
    onSettled: async () => {
      setActing(null);
      await refresh();
    },
  });
  const taken = (list.data ?? []).map((one) => one.name);
  const prompts = promptsOf(list.data ?? []);
  const shown = visiblePrompts(prompts, origin, "").filter((row) => labels.matches(row.id, search, ...searchTexts(row)));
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
    <LabelsProvider value={labels}><section aria-label="Prompts">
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
        filters={<><FilterGroup label="Origin" options={ORIGIN_FILTERS} value={origin} onChange={setOrigin} /><LabelFilter /></>}
      />
      {list.isError ? (
        unavailable ? (
          <ProblemAlert title="Prompts are not set up" message="This engine has no folder for your own prompts. Add the user-prompts-directory plugin with a user folder to its plugins file, then come back." />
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
      {dialog.kind === "new" ? <PromptEditorDialog row={null} view={false} start={dialog.start} startText={null} onDuplicate={() => undefined} onClose={close} onSaved={() => saved()} /> : null}
      {dialog.kind === "open" ? (
        <EditorOf row={dialog.row} how={dialog.how} taken={taken} onDuplicate={(form) => setDialog({ kind: "new", start: duplicateOf(form, taken) })} onClose={close} onSaved={saved} />
      ) : null}
      {dialog.kind === "export" ? <ExportDialog row={dialog.row} onClose={close} /> : null}
      {dialog.kind === "import" ? <ImportDialog onClose={close} onSaved={saved} /> : null}
    </section></LabelsProvider>
  );
}


export function PromptLibraryTab() {
  const [kind, setKind] = useState<"prompts" | "personality">("prompts");
  return <div className="space-y-4">
    <PillTabs label="Prompt kind" value={kind} onValueChange={setKind} tabs={[{ value: "prompts", label: "Prompts" }, { value: "personality", label: "Personalities" }]} />
    {kind === "prompts" ? <CommandPromptLibrary /> : <PersonalityLibrary />}
  </div>;
}
