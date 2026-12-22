import { useMutation, useQueryClient } from "@tanstack/react-query";
import { EyeIcon, HistoryIcon, PencilIcon, RotateCcwIcon } from "lucide-react";
import { useEffect, useMemo, useReducer } from "react";
import type { KeyboardEvent } from "react";
import { cn } from "cn";

import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { formatRelative } from "../../lib/Format";
import { messageOf } from "../../lib/Errors";
import { notifySuccess } from "../../lib/Toast";
import { DiffView } from "../changes/DiffView";
import { textDiffFile } from "../changes/Changes";
import { Tip } from "../sidebar/Tip";
import { SuspendedCodeViewer } from "../viewer/LazyCodeViewer";
import { LanguageId } from "../viewer/Registry";
import {
  SystemPromptEventKind as K,
  SystemPromptKind,
  SystemPromptMode,
  SystemPromptPhase,
  canRestore,
  canShowHistory,
  canSwitchMode,
  compareOptions,
  compareValue,
  diffAgainst,
  discarding,
  draftTexts,
  editable,
  failure,
  initialModel,
  parseCompare,
  reduceSystemPrompt,
  restoreTexts,
  saving,
  selectedText,
  shownText,
  showsSave,
  tabIsDirty,
  versionInForce,
  versionLabel,
  versionRows,
  closed,
} from "./SystemPromptModel";
import type { SystemPromptModel, SystemPromptState, SystemPromptTexts } from "./SystemPromptModel";

const FILE: Readonly<Record<SystemPromptKind, string>> = { [SystemPromptKind.Replacement]: "system_prompt.md", [SystemPromptKind.Addition]: "system_prompt.append.md" };

const TABS = [
  { value: SystemPromptKind.Replacement, label: "Prompt" },
  { value: SystemPromptKind.Addition, label: "Addition" },
] as const;

type Comparing = SystemPromptModel & { readonly phase: typeof SystemPromptPhase.Comparing };
const isComparing = (model: SystemPromptModel): model is Comparing => model.phase === SystemPromptPhase.Comparing;

function Segmented({ model, send }: { model: SystemPromptModel; send: (event: Parameters<typeof reduceSystemPrompt>[1]) => void }) {
  return (
    <div role="group" aria-label="Text" data-slot="system-prompt-tabs" className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-muted p-0.5">
      {TABS.map((tab) => (
        <Button
          key={tab.value}
          type="button"
          size="xs"
          variant="ghost"
          aria-pressed={model.tab === tab.value}
          onClick={() => send({ kind: K.SelectTab, tab: tab.value })}
          className={cn("rounded-full px-3 hover:bg-transparent", model.tab === tab.value ? "bg-background text-foreground shadow-xs hover:bg-background" : "text-muted-foreground hover:text-foreground")}
        >
          {tab.label}
          {tabIsDirty(model, tab.value) ? <span aria-hidden="true" data-slot="system-prompt-dirty" className="size-1.5 rounded-full bg-primary" /> : null}
        </Button>
      ))}
    </div>
  );
}

function History({ model, send }: { model: SystemPromptModel; send: (event: Parameters<typeof reduceSystemPrompt>[1]) => void }) {
  const inForce = versionInForce(model.host);
  const selected = isComparing(model) ? model.selected : null;
  return (
    <nav aria-label="History" data-slot="system-prompt-history" className="flex w-40 shrink-0 flex-col gap-0.5 overflow-y-auto border-l p-1.5">
      {versionRows(model.host).map((row) => (
        <Button
          key={row.version}
          type="button"
          size="sm"
          variant="ghost"
          aria-pressed={selected === row.version}
          data-version={row.version}
          onClick={() => send({ kind: K.SelectVersion, version: row.version })}
          className={cn("h-auto w-full justify-start gap-2 px-2 py-1.5", selected === row.version ? "bg-muted" : "")}
        >
          <span className="font-medium tabular-nums">{versionLabel(row.version)}</span>
          {row.at === null ? null : <span className="min-w-0 flex-1 truncate text-left text-xs font-normal text-muted-foreground">{formatRelative(row.at)}</span>}
          {inForce === row.version ? (
            <span data-slot="system-prompt-in-force" title="In force" className="ml-auto size-1.5 shrink-0 rounded-full bg-primary">
              <span className="sr-only">In force</span>
            </span>
          ) : null}
        </Button>
      ))}
    </nav>
  );
}

function DiffToolbar({ model, send, onRestore }: { model: Comparing; send: (event: Parameters<typeof reduceSystemPrompt>[1]) => void; onRestore: () => void }) {
  const options = compareOptions(model.host, model.selected);
  const value = compareValue(model.compare);
  return (
    <div className="flex shrink-0 items-center gap-2 border-b px-3 py-1.5 text-xs text-muted-foreground" data-slot="system-prompt-diff-bar">
      <span>Compare {versionLabel(model.selected)} with</span>
      <Select value={value} onValueChange={(next) => send({ kind: K.SetCompare, compare: parseCompare(next ?? "") })}>
        <SelectTrigger size="sm" aria-label="Compare with">
          {options.find((option) => option.value === value)?.label ?? "Previous"}
        </SelectTrigger>
        <SelectContent alignItemWithTrigger={false}>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {canRestore(model) ? (
        <Button type="button" size="sm" className="ml-auto" onClick={onRestore}>
          <RotateCcwIcon aria-hidden="true" data-icon="inline-start" />
          Restore
        </Button>
      ) : null}
    </div>
  );
}

const CLOSE_REASON_ESCAPE = "escape-key";
const CLOSE_REASON_PRESS = "close-press";

/**
 * The system prompt dialog (Settings, Sessions, General): two texts in one CodeMirror view that is read-only or editable, the last versions in a side column,
 * and a diff of one version. The state is one reducer (`SystemPromptModel`); this component sends events and draws what the state allows.
 * It saves through `system_prompt.set` (a Restore is a save of an older version's texts) and calls `onClose` when the model says closed.
 */
export function SystemPromptDialog({ state, onClose }: { state: SystemPromptState; onClose: () => void }) {
  const client = useClient();
  const queries = useQueryClient();
  const [model, send] = useReducer(reduceSystemPrompt, state, initialModel);
  useEffect(() => send({ kind: K.Sync, host: state }), [state]);
  useEffect(() => {
    if (closed(model)) onClose();
  }, [model, onClose]);
  const write = useMutation({
    mutationFn: ({ texts, revision }: { ticket: number; texts: SystemPromptTexts; revision: string }) => client.systemPrompt.set({ ...texts, expectedRevision: revision }),
    onSuccess: (answer, { ticket }) => {
      queries.setQueryData(keys.systemPrompt, answer);
      send({ kind: K.Saved, ticket, host: answer });
      notifySuccess("Saved");
    },
    onError: (error, { ticket }) => send({ kind: K.Rejected, ticket, message: messageOf(error) }),
    onSettled: () => queries.invalidateQueries({ queryKey: keys.systemPrompt }),
  });
  const submit = (texts: SystemPromptTexts, kind: typeof K.Save | typeof K.Restore): void => {
    send({ kind });
    write.mutate({ ticket: model.ticket + 1, texts, revision: model.host.revision });
  };
  const save = (): void => {
    if (showsSave(model) && !saving(model)) submit(draftTexts(model), K.Save);
  };
  const restore = (): void => {
    if (isComparing(model) && canRestore(model)) submit(restoreTexts(model), K.Restore);
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      save();
    }
  };
  const onText = useMemo(() => (text: string) => send({ kind: K.Edit, text }), []);
  const comparing = isComparing(model);
  const message = failure(model);
  const tabName = model.tab === SystemPromptKind.Replacement ? "Prompt" : "Addition";
  const editing = model.mode === SystemPromptMode.Edit;
  const against = comparing ? diffAgainst(model) : null;
  const count = model.host.versions.length;

  return (
    <>
      <Dialog
        open
        onOpenChange={(open, details) => {
          // Only the close button and Escape close it: a click outside or a focus change (as the discard question closes) does not.
          if (open || (details.reason !== CLOSE_REASON_ESCAPE && details.reason !== CLOSE_REASON_PRESS)) return;
          send({ kind: details.reason === CLOSE_REASON_ESCAPE && comparing ? K.Deselect : K.RequestClose });
        }}
      >
        <DialogContent scrollable className="h-[min(90dvh,60rem)] sm:max-w-5xl" data-slot="system-prompt-dialog" onKeyDown={onKeyDown}>
          <DialogHeader className="flex-row items-center gap-2 py-2! pl-3!">
            <DialogTitle className="sr-only">System prompt</DialogTitle>
            <Segmented model={model} send={send} />
            <div className="ml-auto flex items-center gap-1">
              {canSwitchMode(model) ? (
                <Tip label={editing ? "View" : "Edit"}>
                  <Button type="button" variant={editing ? "secondary" : "ghost"} size="icon-sm" aria-label="Edit" aria-pressed={editing} onClick={() => send({ kind: K.SetMode, mode: editing ? SystemPromptMode.View : SystemPromptMode.Edit })}>
                    {editing ? <EyeIcon aria-hidden="true" /> : <PencilIcon aria-hidden="true" />}
                  </Button>
                </Tip>
              ) : null}
              {canShowHistory(model) ? (
                <Tip label="History">
                  <Button type="button" variant={model.history ? "secondary" : "ghost"} size="sm" aria-label="History" aria-pressed={model.history} data-count={count} onClick={() => send({ kind: K.ToggleHistory })}>
                    <HistoryIcon aria-hidden="true" />
                    <span className="text-xs tabular-nums" data-slot="system-prompt-count">
                      {count}
                    </span>
                  </Button>
                </Tip>
              ) : null}
            </div>
          </DialogHeader>
          <div className="flex min-h-0 flex-1 border-t">
            <div className="flex min-w-0 flex-1 flex-col">
              {comparing && against !== null ? <DiffToolbar model={model} send={send} onRestore={restore} /> : null}
              <div className="min-h-0 flex-1">
                {comparing && against !== null ? (
                  <div className="h-full overflow-auto p-2" data-slot="system-prompt-diff" data-against={against.label}>
                    <DiffView file={textDiffFile(FILE[model.tab], against.text, selectedText(model))} />
                  </div>
                ) : null}
                <div className={comparing ? "hidden" : "h-full"} data-slot="system-prompt-editor">
                  <SuspendedCodeViewer key={model.tab} path={FILE[model.tab]} language={LanguageId.Markdown} content={shownText(model)} label={tabName} wrap editable={editable(model)} onChange={onText} />
                </div>
              </div>
            </div>
            {model.history && canShowHistory(model) ? <History model={model} send={send} /> : null}
          </div>
          <div className="flex shrink-0 items-center gap-3 border-t px-4 py-2" data-slot="system-prompt-footer">
            {message === null ? (
              <DialogDescription className="min-w-0 flex-1 truncate text-xs">{model.host.writable ? "Applies from the next message." : "This host keeps no folder for it: it is read only."}</DialogDescription>
            ) : (
              <span role="alert" className="min-w-0 flex-1 truncate text-xs text-destructive">
                {message}
              </span>
            )}
            {showsSave(model) ? (
              <Button type="button" size="sm" disabled={saving(model)} onClick={save}>
                {saving(model) ? <Spinner className="mr-1 size-3.5" /> : null}
                Save
              </Button>
            ) : null}
          </div>
        </DialogContent>
      </Dialog>
      <AlertDialog open={discarding(model)} onOpenChange={(open, details) => (open || details.reason === "close-press" ? undefined : send({ kind: K.KeepEditing }))}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard your changes?</AlertDialogTitle>
            <AlertDialogDescription>The text holds changes that are not saved. Closing it drops them.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => send({ kind: K.KeepEditing })}>Keep editing</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => send({ kind: K.Discard })}>
              Discard
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

