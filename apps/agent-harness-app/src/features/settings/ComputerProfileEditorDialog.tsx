import { useState } from "react";
import type { Dispatch } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { isAgentError } from "@agent-harness/client-sdk";
import { COMPUTER_PROFILE_LIMITS } from "@agent-harness/protocol/ComputerAutomation";

import { ComputerAccessProfileMode } from "../../../../../packages/core/src/ComputerProfiles";
import { messageOf } from "../../lib/Errors";
import {
  ComputerProfileEditorKind, ComputerProfileEventKind, PreviewVerdict, canSave, draftErrors, emptyAllowListWarning, isOpen, nameClash, outdatedNotice, patternLines, patternRefusal, previewWindow,
} from "./ComputerProfileEditor";
import type { ComputerProfileEditorState, ComputerProfileEvent, ProfileDraft } from "./ComputerProfileEditor";
import { usePutComputerProfile } from "./ComputerProfiles";

// The dialog that makes or changes one computer access profile (docs/COMPUTER.md): a name, a description, a mode and the window patterns, one per line, with a live check of a sample
// window against the draft. The state is the reducer's (ComputerProfileEditor.ts), held by the tab; what is drawn and whether Save is offered is read from it.

const MODE_LABEL: Readonly<Record<ComputerAccessProfileMode, string>> = {
  [ComputerAccessProfileMode.AllowList]: "Allow list: only these windows",
  [ComputerAccessProfileMode.DenyList]: "Deny list: every window except these",
};

function Preview({ draft }: { readonly draft: ProfileDraft }) {
  const [processName, setProcessName] = useState("");
  const [title, setTitle] = useState("");
  const result = processName.trim() === "" && title.trim() === "" ? null : previewWindow(draft, { processName, title });
  const tone = result === null ? "" : result.verdict === PreviewVerdict.Allowed ? "text-foreground" : result.verdict === PreviewVerdict.Refused ? "text-destructive" : "text-muted-foreground";
  return (
    <section aria-label="Preview" className="flex flex-col gap-1">
      <h3 className="text-sm font-medium">Try a window</h3>
      <Input aria-label="Sample process name" placeholder="notepad.exe" className="h-(--chrome-control-height) font-mono" value={processName} onChange={(event) => setProcessName(event.target.value)} />
      <Input aria-label="Sample window title" placeholder="Untitled - Notepad" className="h-(--chrome-control-height)" value={title} onChange={(event) => setTitle(event.target.value)} />
      <p role="status" aria-label="Preview result" data-verdict={result?.verdict ?? ""} data-rule={result?.rule ?? ""} className={`min-h-4 text-xs ${tone}`}>
        {result === null ? null : result.text}
      </p>
    </section>
  );
}

/** The editor of the tab: shown while the state holds a draft; the tab marks the draft outdated. */
export function ComputerProfileEditorDialog({ state, dispatch }: { readonly state: ComputerProfileEditorState; readonly dispatch: Dispatch<ComputerProfileEvent> }) {
  const save = usePutComputerProfile(
    () => dispatch({ kind: ComputerProfileEventKind.Saved }),
    (error) => dispatch({ kind: ComputerProfileEventKind.Rejected, error: { code: isAgentError(error) ? error.code : "error", message: messageOf(error) } }),
  );
  if (!isOpen(state) || state.kind === ComputerProfileEditorKind.Closed) {
    return null;
  }
  const draft = state.draft;
  const saving = state.kind === ComputerProfileEditorKind.Saving;
  const target = "target" in state ? state.target : null;
  const errors = draftErrors(draft);
  const nameText = errors.name ?? nameClash(state);
  const patternsText = errors.patterns ?? patternRefusal(state);
  const notice = outdatedNotice(state);
  const change = (patch: Partial<ProfileDraft>): void => dispatch({ kind: ComputerProfileEventKind.Change, patch });
  const submit = (): void => {
    if (canSave(state)) {
      dispatch({ kind: ComputerProfileEventKind.Save });
      save.mutate({ ...(target === null ? {} : { profileId: target.id }), name: draft.name.trim(), description: draft.description, mode: draft.mode, patterns: patternLines(draft.patterns) });
    }
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : dispatch({ kind: ComputerProfileEventKind.Cancel }))}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{target === null ? "New computer profile" : `Edit ${draft.name || "profile"}`}</DialogTitle>
          <DialogDescription>Which windows an agent may use. The host applies a profile; the model never sees it.</DialogDescription>
        </DialogHeader>
        {notice === null ? null : <p role="status" data-slot="outdated-notice" className="rounded-md border px-2 py-1 text-xs">{notice}</p>}
        {state.kind === ComputerProfileEditorKind.Failed ? <ProblemAlert message={state.error.message} /> : null}
        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-1 text-sm">
            Name
            <Input aria-label="Profile name" aria-invalid={nameText !== null} className="h-(--chrome-control-height)" value={draft.name} disabled={saving} onChange={(event) => change({ name: event.target.value })} />
            {nameText === null ? null : <span role="alert" data-slot="name-error" className="text-xs text-destructive">{nameText}</span>}
          </label>
          <label className="flex flex-col gap-1 text-sm">
            Description
            <Textarea aria-label="Profile description" rows={2} aria-invalid={errors.description !== null} value={draft.description} disabled={saving} onChange={(event) => change({ description: event.target.value })} />
            {errors.description === null ? null : <span role="alert" className="text-xs text-destructive">{errors.description}</span>}
          </label>
          <label className="flex flex-col gap-1 text-sm">
            Mode
            <NativeSelect aria-label="Profile mode" value={draft.mode} disabled={saving} onChange={(event) => change({ mode: event.target.value as ComputerAccessProfileMode })}>
              {Object.values(ComputerAccessProfileMode).map((mode) => <option key={mode} value={mode}>{MODE_LABEL[mode]}</option>)}
            </NativeSelect>
          </label>
          <label className="flex flex-col gap-1 text-sm">
            Windows, one pattern per line
            <Textarea aria-label="Profile patterns" rows={5} className="font-mono text-xs" placeholder={"process:notepad.exe\ntitle:*invoice*"} aria-invalid={patternsText !== null} value={draft.patterns} disabled={saving} onChange={(event) => change({ patterns: event.target.value })} />
            <span className="text-xs text-muted-foreground">{patternLines(draft.patterns).length} of at most {COMPUTER_PROFILE_LIMITS.patterns}. process:name.exe names a program by its file name; title:text matches the window title, and * matches any run. Case is ignored.</span>
            {patternsText === null ? null : <span role="alert" data-slot="patterns-error" className="text-xs text-destructive">{patternsText}</span>}
          </label>
          {emptyAllowListWarning(draft) ? <p role="status" data-slot="empty-allow-warning" className="rounded-md border border-destructive px-2 py-1 text-xs text-destructive">An allow list with no pattern refuses every window: the agent could use nothing.</p> : null}
          <Preview draft={draft} />
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => dispatch({ kind: ComputerProfileEventKind.Cancel })}>Cancel</Button>
          <Button type="button" disabled={!canSave(state)} onClick={submit}>{saving ? "Saving" : "Save"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
