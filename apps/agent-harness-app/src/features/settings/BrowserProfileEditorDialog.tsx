import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { Dispatch } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { isAgentError } from "@agent-harness/client-sdk";
import { BROWSER_PROFILE_LIMITS } from "@agent-harness/protocol/BrowserAutomation";

import { BrowserAccessProfileMode } from "../../../../../packages/core/src/BrowserProfiles";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import {
  BrowserProfileEditorKind, BrowserProfileEventKind, PreviewVerdict, canSave, draftErrors, emptyAllowListWarning, isOpen, nameClash, outdatedNotice, patternLines, patternRefusal, previewUrl,
} from "./BrowserProfileEditor";
import type { BrowserProfileEditorState, BrowserProfileEvent, ProfileDraft } from "./BrowserProfileEditor";

// The dialog that makes or changes one browser access profile (docs/BROWSER_PROFILES.md): a name, a description, a mode and the host patterns, one per line, with a live preview of
// what the draft would do with a URL. The state is the reducer's (BrowserProfileEditor.ts), held by the tab; what is drawn and whether Save is offered is read from it.

const MODE_LABEL: Readonly<Record<BrowserAccessProfileMode, string>> = {
  [BrowserAccessProfileMode.AllowList]: "Allow list: only these sites",
  [BrowserAccessProfileMode.DenyList]: "Deny list: every public site except these",
};

function Preview({ draft }: { readonly draft: ProfileDraft }) {
  const [sample, setSample] = useState("");
  const result = sample.trim() === "" ? null : previewUrl(draft, sample);
  const tone = result === null ? "" : result.verdict === PreviewVerdict.Allowed ? "text-foreground" : result.verdict === PreviewVerdict.Refused ? "text-destructive" : "text-muted-foreground";
  return (
    <section aria-label="Preview" className="flex flex-col gap-1">
      <h3 className="text-sm font-medium">Try a URL</h3>
      <Input aria-label="Sample URL" placeholder="https://example.com/page" className="h-(--chrome-control-height) font-mono" value={sample} onChange={(event) => setSample(event.target.value)} />
      <p role="status" aria-label="Preview result" data-verdict={result?.verdict ?? ""} data-rule={result?.rule ?? ""} className={`min-h-4 text-xs ${tone}`}>
        {result === null ? null : result.text}
      </p>
    </section>
  );
}

/** The editor of the tab: shown while the state holds a draft; `current` is not needed here, the tab marks the draft outdated. */
export function BrowserProfileEditorDialog({ state, dispatch }: { readonly state: BrowserProfileEditorState; readonly dispatch: Dispatch<BrowserProfileEvent> }) {
  const client = useClient();
  const queries = useQueryClient();
  const save = useMutation({
    mutationFn: (input: { readonly id: string | null; readonly draft: ProfileDraft }) =>
      client.browserProfiles.put({ ...(input.id === null ? {} : { profileId: input.id }), name: input.draft.name.trim(), description: input.draft.description, mode: input.draft.mode, patterns: patternLines(input.draft.patterns) }),
    onSuccess: () => {
      dispatch({ kind: BrowserProfileEventKind.Saved });
      void queries.invalidateQueries({ queryKey: keys.commands.browserProfiles });
    },
    onError: (error) => dispatch({ kind: BrowserProfileEventKind.Rejected, error: { code: isAgentError(error) ? error.code : "error", message: messageOf(error) } }),
  });
  if (!isOpen(state) || state.kind === BrowserProfileEditorKind.Closed) {
    return null;
  }
  const draft = state.draft;
  const saving = state.kind === BrowserProfileEditorKind.Saving;
  const target = "target" in state ? state.target : null;
  const errors = draftErrors(draft);
  const clash = nameClash(state);
  const nameText = errors.name ?? clash;
  const patternsText = errors.patterns ?? patternRefusal(state);
  const notice = outdatedNotice(state);
  const change = (patch: Partial<ProfileDraft>): void => dispatch({ kind: BrowserProfileEventKind.Change, patch });
  const submit = (): void => {
    if (canSave(state)) {
      dispatch({ kind: BrowserProfileEventKind.Save });
      save.mutate({ id: target === null ? null : target.id, draft });
    }
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : dispatch({ kind: BrowserProfileEventKind.Cancel }))}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{target === null ? "New browser profile" : `Edit ${draft.name || "profile"}`}</DialogTitle>
          <DialogDescription>Which sites the browser may open. The host applies a profile; the model never sees it.</DialogDescription>
        </DialogHeader>
        {notice === null ? null : <p role="status" data-slot="outdated-notice" className="rounded-md border px-2 py-1 text-xs">{notice}</p>}
        {state.kind === BrowserProfileEditorKind.Failed ? <ProblemAlert message={state.error.message} /> : null}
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
            <NativeSelect aria-label="Profile mode" value={draft.mode} disabled={saving} onChange={(event) => change({ mode: event.target.value as BrowserAccessProfileMode })}>
              {Object.values(BrowserAccessProfileMode).map((mode) => <option key={mode} value={mode}>{MODE_LABEL[mode]}</option>)}
            </NativeSelect>
          </label>
          <label className="flex flex-col gap-1 text-sm">
            Sites, one per line
            <Textarea aria-label="Profile patterns" rows={5} className="font-mono text-xs" placeholder={"example.com\n*.example.com"} aria-invalid={patternsText !== null} value={draft.patterns} disabled={saving} onChange={(event) => change({ patterns: event.target.value })} />
            <span className="text-xs text-muted-foreground">{patternLines(draft.patterns).length} of at most {BROWSER_PROFILE_LIMITS.patterns}. A name such as example.com, or *.example.com for its subdomains.</span>
            {patternsText === null ? null : <span role="alert" data-slot="patterns-error" className="text-xs text-destructive">{patternsText}</span>}
          </label>
          {emptyAllowListWarning(draft) ? <p role="status" data-slot="empty-allow-warning" className="rounded-md border border-destructive px-2 py-1 text-xs text-destructive">An allow list with no site refuses every site: the browser could open nothing.</p> : null}
          <Preview draft={draft} />
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => dispatch({ kind: BrowserProfileEventKind.Cancel })}>Cancel</Button>
          <Button type="button" disabled={!canSave(state)} onClick={submit}>{saving ? "Saving" : "Save"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
