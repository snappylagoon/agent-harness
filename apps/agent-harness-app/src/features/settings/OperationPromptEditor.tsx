import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { DialogBody, DialogFooter } from "@/components/ui/dialog";
import { DocumentView, DocumentViewSwitch, YamlPreview } from "@/components/ui/document-view";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { lineDiff } from "@agent-harness/client-sdk";
import { cn } from "cn";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { toPreviewYaml } from "../../lib/PreviewYaml";
import { notifySuccess } from "../../lib/Toast";
import { DiffBody } from "../history/VersionCompare";
import { HistoryPanel } from "../history/HistoryPanel";
import { refusalOf } from "../history/History";
import { useDocumentSource } from "../history/useVersions";
import { SettingsGroup, SettingsRow } from "./Group";
import { checkPrompt, legendOf, splitPrompt } from "./Prompts";
import type { PromptDetail } from "./Prompts";
import { checkTypePrompt, typePromptOf, typeTemplateOf } from "./SessionPrompts";


function DiffView({ before, after, against }: { before: string; after: string; against: string }) {
  const lines = lineDiff(before, after);
  const changed = lines.some((line) => line.kind !== "same");
  return (
    <div aria-label={`Difference from the ${against}`} role="group" className="flex flex-col gap-1">
      {changed ? null : <p className="text-xs text-muted-foreground">Same as the {against}.</p>}
      <pre className="max-h-80 overflow-auto rounded-md border bg-muted/30 p-2 font-mono text-xs whitespace-pre-wrap">
        {lines.map((line, at) => (
          <div key={at} data-diff={line.kind} className={cn(line.kind === "added" && "bg-emerald-500/15", line.kind === "removed" && "bg-destructive/15")}>
            {line.kind === "added" ? "+ " : line.kind === "removed" ? "- " : "  "}
            {line.text}
          </div>
        ))}
      </pre>
    </div>
  );
}

function Problems({ problems }: { problems: readonly string[] }) {
  return problems.length === 0 ? null : (
    <ul aria-label="Problems" className="flex flex-col gap-0.5 text-xs text-destructive">
      {problems.map((problem) => <li key={problem}>{problem}</li>)}
    </ul>
  );
}

function Legend({ detail }: { detail: PromptDetail }) {
  return (
    <SettingsRow
      label="Parameters"
      description="Filled in by the engine each time the prompt runs."
      below={
        <ul aria-label="Parameters" className="flex flex-col gap-0.5 font-mono text-xs text-muted-foreground">
          {legendOf(detail.builtin.parameters).map((line) => <li key={line}>{line}</li>)}
        </ul>
      }
    />
  );
}

function useDetail(id: string) {
  const client = useClient();
  return useQuery({ queryKey: keys.prompts.get(id), queryFn: () => client.prompts.get({ id }), retry: false });
}

export const resetNote = (id: string, version: number | null): string => (version === null ? `${id} is built-in again. This cannot be undone.` : `${id} is built-in again. The file is restorable from History.`);

function BuiltinDiff({ id, overridden }: { id: string; overridden: boolean }) {
  const client = useClient();
  const found = useQuery({
    queryKey: [...keys.versions.list("prompt", id), "diff", "builtin", "latest"] as const,
    queryFn: () => client.versions.diff({ kind: "prompt", key: id, from: "builtin", to: "latest" }),
    enabled: overridden,
    retry: false,
  });
  if (!overridden) {
    return <p className="text-xs text-muted-foreground">Same as the built-in text.</p>;
  }
  return (
    <div role="region" aria-label="Changes from built-in to current" className="flex flex-col gap-2">
      {found.isError ? <p role="alert" className="text-sm text-destructive">{refusalOf(found.error)}</p> : null}
      {found.isPending ? <Spinner className="size-4" /> : null}
      {found.isSuccess ? <DiffBody diff={found.data} /> : null}
    </div>
  );
}

function PromptHistory({ id, onRestored }: { id: string; onRestored: () => void }) {
  const source = useDocumentSource("prompt", id);
  return (
    <section aria-label="History of the prompt">
      <HistoryPanel source={source} invalidate={[keys.prompts.all]} onRestored={onRestored} />
    </section>
  );
}

function GlobalFile({ detail, text, onText, onSaved, onNote, note }: { detail: PromptDetail; text: string; note: string | null; onText: (text: string) => void; onSaved: () => void; onNote: (note: string | null) => void }) {
  const client = useClient();
  const queries = useQueryClient();
  const [diff, setDiff] = useState(false);
  const [history, setHistory] = useState(false);
  const [view, setView] = useState<DocumentView>(DocumentView.Yaml);
  const store = async (answer: PromptDetail, message: string, note: string | null): Promise<void> => {
    await queries.invalidateQueries({ queryKey: keys.prompts.all });
    notifySuccess(message);
    onNote(note);
    onSaved();
  };
  const save = useMutation({ mutationFn: () => client.prompts.set({ id: detail.id, text }), onSuccess: (answer) => store(answer, `Saved ${detail.id}`, null) });
  const reset = useMutation({ mutationFn: () => client.prompts.reset({ id: detail.id }), onSuccess: (answer) => store(answer, resetNote(detail.id, answer.version), resetNote(detail.id, answer.version)) });
  const problems = checkPrompt(text, detail.builtin.parameters.map((parameter) => parameter.name));
  const dirty = text !== detail.fileText;
  const refusal = save.isError ? messageOf(save.error) : null;
  const busy = save.isPending || reset.isPending;
  const parts = splitPrompt(text);
  return (
    <>
      <div className="shrink-0 px-4 pb-3">
        <DocumentViewSwitch value={view} onChange={setView} disabled={busy} formAvailable={parts !== null} />
      </div>
      <DialogBody className="space-y-3">
        {note === null ? null : <p role="status" className="text-sm text-muted-foreground">{note}</p>}
        <SettingsGroup>
          <SettingsRow
            label={view === DocumentView.Form ? "Text" : "File"}
            htmlFor="prompt-text"
            description={view === DocumentView.Form ? undefined : "Front matter (description and parameters), then the text."}
            invalid={problems.length > 0 || refusal !== null}
            below={
              <div className="flex flex-col gap-2">
                {detail.refused === null ? null : <ProblemAlert title="The file on disk was refused" message={detail.refused} />}
                <Textarea
                  id="prompt-text"
                  className="min-h-72 font-mono text-xs"
                  spellCheck={false}
                  value={view === DocumentView.Form && parts !== null ? parts.body : text}
                  aria-invalid={problems.length > 0 || refusal !== null}
                  onChange={(event) => {
                    save.reset();
                    onText(view === DocumentView.Form && parts !== null
                      ? `${parts.header.endsWith("\n") ? parts.header : `${parts.header}\n`}${event.target.value}`
                      : event.target.value);
                  }}
                />
                <Problems problems={problems} />
                {refusal === null ? null : <p role="alert" className="text-xs text-destructive">{refusal}</p>}
              </div>
            }
          />
          <Legend detail={detail} />
          <SettingsRow label="Changes" description="The text in use, against the built-in text." below={
              <div className="flex flex-col gap-3">
                {diff ? <BuiltinDiff id={detail.id} overridden={detail.overridden} /> : null}
                {diff && dirty ? <DiffView before={detail.fileText} after={text} against="saved file" /> : null}
                {history ? <PromptHistory id={detail.id} onRestored={onSaved} /> : null}
              </div>
            }>
            <Button type="button" size="sm" variant="outline" aria-pressed={diff} onClick={() => setDiff(!diff)}>Diff</Button>
            <Button type="button" size="sm" variant="outline" aria-pressed={history} onClick={() => setHistory(!history)}>History</Button>
          </SettingsRow>
        </SettingsGroup>
        {reset.isError ? <ProblemAlert message={messageOf(reset.error)} /> : null}
      </DialogBody>
      <DialogFooter>
        <AlertDialog>
          <AlertDialogTrigger render={<Button type="button" size="sm" variant="outline" disabled={busy || (!detail.overridden && detail.refused === null)} />}>Reset</AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Reset {detail.id}?</AlertDialogTitle>
              <AlertDialogDescription>
                Your file is removed and the built-in text is used again. {detail.version === null ? "This cannot be undone." : "The file is kept in History, so it can be restored."}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Keep it</AlertDialogCancel>
              <AlertDialogAction onClick={() => reset.mutate()}>Reset</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
        <Button type="button" size="sm" disabled={busy || !dirty || problems.length > 0} onClick={() => save.mutate()}>
          {save.isPending ? <Spinner className="mr-1 size-3.5" /> : null}
          Save
        </Button>
      </DialogFooter>
    </>
  );
}

export function GlobalPromptEditor({ id }: { id: string }) {
  const detail = useDetail(id);
  const [text, setText] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  if (detail.isError) {
    return <><DialogBody><ProblemAlert message={messageOf(detail.error)} /></DialogBody><DialogFooter showCloseButton /></>;
  }
  if (!detail.isSuccess) {
    return <DialogBody><Spinner className="size-4" /></DialogBody>;
  }
  return <GlobalFile key={detail.data.fileText} detail={detail.data} note={note} text={text ?? detail.data.fileText} onText={(next) => { setNote(null); setText(next); }} onSaved={() => setText(null)} onNote={setNote} />;
}

function TypeText({ detail, stored, onApply }: { detail: PromptDetail; stored: unknown; onApply: (next: unknown) => void }) {
  const inherited = detail.current.template;
  const [text, setText] = useState(typeTemplateOf(stored) ?? inherited);
  const [diff, setDiff] = useState(false);
  const [view, setView] = useState<DocumentView>(DocumentView.Form);
  const problems = checkTypePrompt(text, detail.builtin.parameters.map((parameter) => parameter.name));
  const draft = typePromptOf(detail.id, detail.builtin, text);
  return (
    <>
      <div className="shrink-0 px-4 pb-3">
        <DocumentViewSwitch value={view} onChange={setView} />
      </div>
      <DialogBody className="space-y-3">
        {view === DocumentView.Yaml ? (
          <>
            <YamlPreview label="Operation prompt YAML" text={toPreviewYaml(draft)} />
            <Problems problems={problems} />
          </>
        ) : (
        <SettingsGroup>
          <SettingsRow
            label="Text"
            htmlFor="type-prompt-text"
            description="Starts from the text in use now."
            invalid={problems.length > 0}
            below={
              <div className="flex flex-col gap-2">
                <Textarea id="type-prompt-text" className="min-h-56 font-mono text-xs" spellCheck={false} value={text} aria-invalid={problems.length > 0} onChange={(event) => setText(event.target.value)} />
                <Problems problems={problems} />
              </div>
            }
          />
          <Legend detail={detail} />
          <SettingsRow label="Changes" description="This text, against the one it replaces." below={diff ? <DiffView before={inherited} after={text} against="inherited text" /> : undefined}>
            <Button type="button" size="sm" variant="outline" aria-pressed={diff} onClick={() => setDiff(!diff)}>Diff</Button>
          </SettingsRow>
        </SettingsGroup>
        )}
      </DialogBody>
      <DialogFooter>
        <Button type="button" size="sm" variant="outline" disabled={stored === undefined} onClick={() => onApply(undefined)}>Reset to inherited</Button>
        <Button type="button" size="sm" disabled={problems.length > 0} onClick={() => onApply(draft)}>Use for this type</Button>
      </DialogFooter>
    </>
  );
}

export function TypePromptEditor({ id, stored, onApply }: { id: string; stored: unknown; onApply: (next: unknown) => void }) {
  const detail = useDetail(id);
  if (detail.isError) {
    return <><DialogBody><ProblemAlert message={messageOf(detail.error)} /></DialogBody><DialogFooter showCloseButton /></>;
  }
  if (!detail.isSuccess) {
    return <DialogBody><Spinner className="size-4" /></DialogBody>;
  }
  return <TypeText detail={detail.data} stored={stored} onApply={onApply} />;
}
