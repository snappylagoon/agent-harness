import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useReducer, useRef, useState } from "react";
import { AUTOMATION_SOURCE_MAX_BYTES, isAgentError } from "@agent-harness/client-sdk";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { ChoiceSelect } from "@/components/ui/choice-select";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ProblemAlert } from "@/components/ProblemAlert";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { busy, dirty, EditorEvent, EditorPhase, editorTransition, type EditorState } from "./Editor";
import { editSource } from "./Source";
import { Captures } from "./Captures";
import { Consent } from "./Consent";
import { Runs } from "./Runs";
import { useLocalization } from "@agent-harness/i18n/react";
import "./automation.css";
const AutomationView = { Scripts: "scripts", Runs: "runs", Captures: "captures", Consent: "consent" } as const;
type AutomationView = (typeof AutomationView)[keyof typeof AutomationView];

export function AutomationDialog({ sessionId, onClose }: { sessionId: string; onClose: () => void }) {
  const client = useClient();
  const { engine } = useLocalization();
  const queries = useQueryClient();
  const [state, send] = useReducer(editorTransition, { phase: EditorPhase.Catalogue } as EditorState);
  const [revision, setRevision] = useState("1");
  const [view, setView] = useState<AutomationView>(AutomationView.Scripts);
  const serial = useRef(0);
  const scripts = useInfiniteQuery({ queryKey: keys.automation.list(sessionId), initialPageParam: undefined as string | undefined, queryFn: ({ pageParam, signal }) => client.automation.scripts.list({ sessionId, limit: 50, cursor: pageParam }, { signal }), getNextPageParam: (page) => page.nextCursor ?? undefined, retry: false });
  const rows = scripts.data?.pages.flatMap((page) => page.items) ?? [];
  const working = busy(state);
  const changed = dirty(state);
  const snapshot = "draft" in state ? state : null;
  const history = state.phase === EditorPhase.History ? state : null;
  const document = snapshot?.base ?? history?.document ?? null;
  const draft = snapshot?.draft;
  const source = draft?.source ?? history?.document.source ?? "";
  const bytes = new TextEncoder().encode(source).byteLength;
  const invalid = draft === undefined || draft.name.trim() === "" || draft.name.length > 200 || !draft.name.isWellFormed() || draft.name.includes("\0") || !source.isWellFormed() || bytes > AUTOMATION_SOURCE_MAX_BYTES;
  const navigate = (): boolean => {
    if (working) return false;
    if (!changed) return true;
    send({ type: EditorEvent.Problem, message: "Save or discard your draft before leaving it." });
    return false;
  };
  const close = (): void => { if (changed) setView("scripts"); if (state.phase === EditorPhase.Loading || navigate()) onClose(); };
  const failed = (request: number, error: unknown): void => send({ type: EditorEvent.Failed, request, conflict: isAgentError(error) && error.code === AiErrorCode.VersionConflict, message: isAgentError(error) && error.code === AiErrorCode.VersionConflict ? "This script changed elsewhere. Your draft is preserved below. Copy any changes you need before reloading the current revision." : messageOf(error) });
  const load = async (scriptId: string, version?: number, force = false): Promise<void> => {
    if (!force && !navigate()) return;
    const request = ++serial.current;
    send({ type: EditorEvent.Load, request });
    try {
      const current = await queries.fetchQuery({ queryKey: keys.automation.get(scriptId), queryFn: ({ signal }) => client.automation.scripts.get({ scriptId }, { signal }), staleTime: 0 });
      const selected = version === undefined ? current : await queries.fetchQuery({ queryKey: keys.automation.get(scriptId, version), queryFn: ({ signal }) => client.automation.scripts.get({ scriptId, revision: version }, { signal }), staleTime: 0 });
      send({ type: EditorEvent.Loaded, request, document: selected, historical: version !== undefined, latestRevision: current.revision });
      setRevision(String(selected.revision));
    } catch (error) { failed(request, error); }
  };
  const refresh = (): void => { void queries.invalidateQueries({ queryKey: keys.automation.all }); };
  const save = async (): Promise<void> => {
    if (state.phase !== EditorPhase.Draft || invalid || !changed) return;
    const request = ++serial.current;
    send({ type: EditorEvent.Save, request });
    try {
      const input = { name: state.draft.name, source: state.draft.source, manifest: { apiVersion: 1 as const, language: state.draft.language } };
      const saved = state.base === null ? await client.automation.scripts.create({ ...input, sessionId }) : await client.automation.scripts.update({ ...input, scriptId: state.base.id, expectedRevision: state.base.revision });
      send({ type: EditorEvent.Saved, request, document: saved });
      refresh();
    } catch (error) { failed(request, error); }
  };
  const remove = async (): Promise<void> => {
    if (state.phase !== EditorPhase.ConfirmDelete || state.base === null) return;
    const request = ++serial.current;
    send({ type: EditorEvent.Delete, request });
    try {
      await client.automation.scripts.delete({ scriptId: state.base.id, expectedRevision: state.base.revision });
      send({ type: EditorEvent.Deleted, request });
      refresh();
    } catch (error) { failed(request, error); }
  };
  return (
    <Dialog open onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent className="automation-dialog" showCloseButton={false} aria-describedby="automation-help">
        <header className="automation-chrome automation-heading"><DialogTitle>Automation scripts</DialogTitle><Button variant="ghost" onClick={close} disabled={state.phase === EditorPhase.Saving || state.phase === EditorPhase.Deleting}>Close</Button></header>
        <div className="automation-chrome automation-tabs" role="tablist" aria-label="Session automation views"><Button variant={view === "scripts" ? "default" : "outline"} role="tab" aria-selected={view === "scripts"} disabled={working} onClick={() => setView("scripts")}>Scripts{changed ? " · Unsaved" : ""}</Button><Button variant={view === "runs" ? "default" : "outline"} role="tab" aria-selected={view === "runs"} disabled={working} onClick={() => setView("runs")}>Runs</Button><Button variant={view === "captures" ? "default" : "outline"} role="tab" aria-selected={view === "captures"} disabled={working} onClick={() => setView("captures")}>Browser captures</Button><Button variant={view === "consent" ? "default" : "outline"} role="tab" aria-selected={view === "consent"} disabled={working} onClick={() => setView("consent")}>{engine.t("app.browserConsent.tab")}</Button></div>
        <DialogDescription id="automation-help" className="automation-notice">{view === "consent" ? engine.t("app.browserConsent.help") : view === "scripts" ? "Author source for this session. Execution is unavailable. Saving never runs a script. Keep credentials outside source." :  view === "runs" ? "Durable runs for this session. Execution is unavailable: runs are only read here and queued or active ones can be cancelled." : "Saved browser viewport PNGs for this session. Attaching an image for future model turns requires an explicit action."}</DialogDescription>
        {view === "consent" ? <Consent key={sessionId} sessionId={sessionId} /> : view === "runs" ? <Runs key={sessionId} sessionId={sessionId} /> : view === "captures" ? <Captures key={sessionId} sessionId={sessionId} /> : <div className="automation-layout">
          <aside className="automation-catalogue" aria-label="Session scripts">
            <div className="automation-chrome"><Button variant="outline" disabled={working || changed} onClick={() => send({ type: EditorEvent.New })}>New script</Button></div>
            <div className="automation-script-list">
              {scripts.isPending ? <p role="status">Loading scripts…</p> : null}
              {scripts.isError ? <ProblemAlert message={messageOf(scripts.error)} /> : null}
              {scripts.isSuccess && rows.length === 0 ? <p>No scripts yet.</p> : null}
              {rows.map((row) => <button key={row.id} type="button" className="automation-script" aria-pressed={document?.id === row.id} disabled={working || changed} onClick={() => void load(row.id)}><span>{row.name}</span><small>Revision {row.revision}</small></button>)}
              {scripts.hasNextPage ? <Button variant="outline" disabled={scripts.isFetchingNextPage} onClick={() => void scripts.fetchNextPage()}>More scripts</Button> : null}
            </div>
          </aside>
          <section className="automation-editor" aria-label="Script editor">
            {state.phase === EditorPhase.Loading ? <p role="status">Loading source…</p> : null}
            {"problem" in state && state.problem ? <ProblemAlert message={state.problem} /> : null}
            {state.phase === EditorPhase.Catalogue ? <p>Select a script or create one.</p> : null}
            {draft !== undefined || history !== null ? <>
              <div className="automation-chrome automation-fields">
                <label>Name<Input aria-label="Script name" value={draft?.name ?? history!.document.name} maxLength={200} readOnly={state.phase !== EditorPhase.Draft} onChange={(event) => { if (draft) send({ type: EditorEvent.Change, draft: { ...draft, name: event.target.value } }); }} /></label>
                <div>
                  <label htmlFor="automation-script-language">Language</label>
                  <ChoiceSelect id="automation-script-language" aria-label="Script language" value={draft?.language ?? history!.document.manifest.language} disabled={state.phase !== EditorPhase.Draft} options={[
                    { value: "typescript", label: "TypeScript" },
                    { value: "javascript", label: "JavaScript" },
                  ]} onChange={(language) => { if (draft) send({ type: EditorEvent.Change, draft: { ...draft, language } }); }} />
                </div>
              </div>
              <div className="automation-chrome automation-history">
                <span>{document === null ? "New script" : `Revision ${document.revision}`}{history ? " · Read-only history" : changed ? " · Unsaved draft" : ""}</span>
                {document !== null && history === null ? <><Input aria-label="History revision" type="number" min={1} max={document.revision} value={revision} disabled={working || changed} onChange={(event) => setRevision(event.target.value)} /><Button variant="outline" disabled={working || changed || !Number.isSafeInteger(Number(revision)) || Number(revision) < 1 || Number(revision) > document.revision} onClick={() => void load(document.id, Number(revision))}>View revision</Button></> : null}
                {history ? <Button variant="outline" onClick={() => void load(history.document.id)}>Edit current</Button> : null}
              </div>
              <label className="automation-source-label" htmlFor="automation-source">Source</label>
              <Textarea id="automation-source" aria-label="Script source" spellCheck={false} autoCapitalize="off" autoCorrect="off" value={source} readOnly={state.phase !== EditorPhase.Draft} onChange={(event) => { if (draft) send({ type: EditorEvent.Change, draft: { ...draft, source: editSource(draft.source, event.target.value) } }); }} />
              <div className="automation-metadata"><span>{bytes.toLocaleString()} / {AUTOMATION_SOURCE_MAX_BYTES.toLocaleString()} UTF-8 bytes</span>{document ? <span className="automation-hash" title={document.sourceSha256}>{changed ? "Saved revision SHA-256" : "SHA-256"} {document.sourceSha256}</span> : null}</div>
              {bytes > AUTOMATION_SOURCE_MAX_BYTES ? <p role="alert">Source exceeds the 256 KiB limit.</p> : null}
              {state.phase === EditorPhase.ConfirmDelete ? <div role="alert"><p>Delete “{state.draft.name}”? Its source history remains stored. Session Admin permission is required.</p><Button variant="outline" onClick={() => send({ type: EditorEvent.CancelDelete })}>Keep script</Button><Button variant="destructive" onClick={() => void remove()}>Confirm delete</Button></div> : null}
            </> : null}
          </section>
        </div>}
        <footer className="automation-chrome automation-footer">
          {view !== "scripts" && changed ? <span>Source draft preserved</span> : null}
          {view === "scripts" ? <>
          {working ? <span role="status">{state.phase === EditorPhase.Loading ? "Loading…" : state.phase === EditorPhase.Deleting ? "Deleting…" : "Saving…"}</span> : null}
          {state.phase === EditorPhase.Conflict && state.base ? <Button variant="outline" onClick={() => void load(state.base!.id, undefined, true)}>Reload current and discard draft</Button> : null}
          {state.phase === EditorPhase.Draft ? <><Button variant="outline" disabled={!changed} onClick={() => send({ type: EditorEvent.Discard })}>Discard draft</Button>{state.base ? <Button variant="destructive" disabled={changed} onClick={() => send({ type: EditorEvent.ConfirmDelete })}>Delete script</Button> : null}<Button disabled={invalid || !changed} onClick={() => void save()}>Save source</Button></> : null}
          </> : null}
        </footer>
      </DialogContent>
    </Dialog>
  );
}
