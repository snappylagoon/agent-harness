import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";

import type { MethodResult } from "@agent-harness/client-sdk";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Button } from "@/components/ui/button";
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel, FieldTitle } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { notifySuccess } from "../../lib/Toast";
import { contextWindowOf } from "../chat/Adapter";
import { ModelSelector } from "../chat/ModelSelector";
import { useOfferings } from "../models/Offerings";
import { MODEL_LABEL, choiceOf, withChoice } from "../chat/Settings";
import type { ModelChoice } from "../chat/Settings";
import { SessionUsage } from "../cost/SessionUsage";
import { sessionSettingsSource } from "../history/History";
import { HistoryPanel } from "../history/HistoryPanel";
import { HarnessField } from "./HarnessField";
import { SessionAgent } from "./SessionAgent";
import { IDLE_SAVE, runSave } from "./SaveSteps";
import type { SaveState } from "./SaveSteps";
import { OriginProvider, SettingsSections, useSettingsForm } from "../settings/SettingsSections";
import type { Origin } from "../settings/SettingsSections";
import { sameDoc } from "../settings/TypeSettings";
import type { Dict } from "../settings/TypeSettings";
import { SubAgentTree, Summaries, Timelines } from "../tree/SessionPanel";

// The settings of one session. A session inherits its type's settings and overrides what it sets (the engine's session layer, docs/CONFIGURATION.md):
// every field shows the value the session runs with and where it comes from, an edit is an override, and "Reset to inherited" gives it up. The
// sections are the session types editor's (`SettingsSections`). What else about the session is here, so the chat header can stay bare: its
// title, its model and reasoning level (the labels `model` and `reasoning`, the composer's own choice), its branches, its sub-agents and summaries,
// and what it has used.
//
// The model is not part of the layer: the selector's choice travels with every message (it is the call's own setting, which wins over any layer),
// and the CLI and the composer share it as labels, so a second place for it here would be shadowed by the first. The layer's own
// `agent.generation.text.model` stays reachable in Advanced (JSON), where it applies to a turn no label or call names a model for.

type Settings = MethodResult<"sessions.settings.get">["settings"];

export type SessionSettingsBodyProps = {
  readonly sessionId: string;
  readonly onClose: () => void;
  readonly shownTimelineId: string | null;
  readonly onShowTimeline?: (timelineId: string) => void;
};

export function SessionSettingsBody({ sessionId, onClose, shownTimelineId, onShowTimeline }: SessionSettingsBodyProps) {
  const client = useClient();
  const loaded = useQuery({ queryKey: keys.sessions.get(sessionId), queryFn: () => client.sessions.get({ sessionId }) });
  const settings = useQuery({ queryKey: keys.sessions.settings(sessionId), queryFn: () => client.sessions.settings.get({ sessionId }), gcTime: 0, refetchOnMount: "always" });
  const session = loaded.data?.session;
  const problem = loaded.error ?? settings.error;
  return (
    <>
      <DialogHeader className="border-b px-6 pt-6 pb-4">
        <DialogTitle>Session settings</DialogTitle>
        <DialogDescription id="session-settings-help">
          This session starts from its type&apos;s settings and overrides only what you change here. A name you set is kept: it is no longer named automatically.
        </DialogDescription>
      </DialogHeader>
      {session === undefined || settings.data === undefined ? (
        <div className="flex flex-col gap-3 px-6 py-4">
          {problem === null ? null : <ProblemAlert message={messageOf(problem)} />}
          {problem === null ? <Skeleton className="h-32 w-full" aria-label="Loading session" role="status" /> : null}
        </div>
      ) : (
        <Editor key={settings.data.settings.version} sessionId={sessionId} session={session} settings={settings.data.settings} onClose={onClose} shownTimelineId={shownTimelineId} {...(onShowTimeline === undefined ? {} : { onShowTimeline })} />
      )}
      {session === undefined || settings.data === undefined ? (
        <DialogFooter className="mx-0 mb-0 rounded-b-xl px-6 py-4">
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
        </DialogFooter>
      ) : null}
    </>
  );
}

type SessionRow = MethodResult<"sessions.get">["session"];

function Editor({ sessionId, session, settings, onClose, shownTimelineId, onShowTimeline }: { sessionId: string; session: SessionRow; settings: Settings; onClose: () => void; shownTimelineId: string | null; onShowTimeline?: (timelineId: string) => void }) {
  const client = useClient();
  const queries = useQueryClient();
  const offerings = useOfferings();
  const timelines = useQuery({ queryKey: keys.sessions.timelines(sessionId), queryFn: () => client.sessions.timelines({ sessionId }) });
  const form = useSettingsForm(settings.config as Dict);
  const [title, setTitle] = useState<string | null>(null);
  const [choice, setChoice] = useState<ModelChoice | null>(null);
  const saved = useRef<SaveState>(IDLE_SAVE);
  const [historyOpen, setHistoryOpen] = useState(false);
  const source = useMemo(() => sessionSettingsSource(client, sessionId), [client, sessionId]);

  const typed = title ?? session.title ?? "";
  const picked = choice ?? choiceOf(session.labels);
  const titleChanged = typed.trim() !== (session.title ?? "");
  const choiceChanged = picked.model !== choiceOf(session.labels).model || picked.reasoning !== choiceOf(session.labels).reasoning;
  const layerChanged = !sameDoc(form.draft, settings.config);
  const origin: Origin = {
    effective: settings.effective as Dict,
    inherited: settings.inherited as Dict,
    sources: settings.sources,
    typeCode: settings.sessionType,
    canWiden: settings.canWiden,
  };
  const window = contextWindowOf(offerings.data?.find((offering) => offering.address === session.labels[MODEL_LABEL]));

  const save = useMutation({
    // Two calls; a retry after the second failed does not write the layer again (SaveSteps.ts).
    mutationFn: () =>
      runSave(
        saved,
        {
          writeLayer: async (layer, expectedVersion) => (await client.sessions.settings.update({ sessionId, config: layer, replace: true, expectedVersion })).settings.version,
          writeSession: async () => {
            await client.sessions.update({ sessionId, ...(titleChanged ? { title: typed.trim() === "" ? null : typed.trim() } : {}), ...(choiceChanged ? { labels: withChoice(session.labels, picked) } : {}) });
          },
        },
        { layer: layerChanged ? form.draft : null, version: settings.version, session: titleChanged || choiceChanged },
      ),
    onSuccess: async () => {
      await queries.invalidateQueries({ queryKey: keys.sessions.all });
      notifySuccess("Session settings saved");
      onClose();
    },
  });
  const changed = titleChanged || choiceChanged || layerChanged;

  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 py-4" data-slot="session-settings-body">
        <form
          id="session-settings-form"
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!save.isPending && !form.blocked) {
              if (changed) {
                save.mutate();
              } else {
                onClose();
              }
            }
          }}
        >
          <Field>
            <FieldLabel htmlFor="session-title">Title</FieldLabel>
            <Input id="session-title" autoComplete="off" placeholder="Untitled session" value={typed} onChange={(event) => setTitle(event.target.value)} />
          </Field>
          <Field>
            <FieldTitle>Model and reasoning</FieldTitle>
            <div>
              <ModelSelector sessionId={null} labels={session.labels} draft={{ value: picked, onChange: setChoice }} />
            </div>
            <FieldDescription>Used for the next message, here and in the composer. Default model leaves it to the session defaults.</FieldDescription>
          </Field>
          <HarnessField
            value={typeof form.draft["harness"] === "string" ? form.draft["harness"] : null}
            inherited={typeof origin.inherited["harness"] === "string" ? origin.inherited["harness"] : null}
            onChange={(next) => {
              const { harness: _gone, ...rest } = form.draft;
              void _gone;
              form.edit(next === null ? rest : { ...rest, harness: next });
            }}
          />
          <OriginProvider value={origin}>
            <SettingsSections form={form} without={["model"]} subject="this session" />
          </OriginProvider>
          <p className="text-xs text-muted-foreground">
            Type {session.sessionType}
            {settings.typeVersion === null ? "" : `, settings version ${settings.typeVersion}`}. Overrides: {settings.version === 0 ? "none" : `version ${settings.version}`}.
          </p>
        </form>

        <section aria-label="Settings history" className="flex flex-col gap-3 rounded-lg border p-4">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-sm font-medium">History of the overrides</h4>
            <Button type="button" variant="outline" size="sm" aria-expanded={historyOpen} onClick={() => setHistoryOpen(!historyOpen)}>
              {historyOpen ? "Hide history" : "Show history"}
            </Button>
          </div>
          {/* a restore runs the host's guards again: a refusal (a widening, a fixed graph) stays in the dialog */}
          {historyOpen ? <HistoryPanel source={source} invalidate={[keys.sessions.settings(sessionId), keys.rowModel(sessionId), keys.sessions.all]} /> : null}
        </section>

        <SessionAgent sessionId={sessionId} />

        <div className="rounded-lg border p-4">
          <Timelines sessionId={sessionId} timelines={timelines.data?.items ?? []} shownId={shownTimelineId} activeId={timelines.data?.activeTimelineId ?? null} {...(onShowTimeline === undefined ? {} : { onShow: onShowTimeline })} />
        </div>

        <section aria-label="Details" className="flex flex-col gap-4 rounded-lg border p-4">
          <h4 className="text-sm font-medium">Details</h4>
          <SubAgentTree session={{ id: sessionId, title: session.title, agentRef: session.agentRef, state: session.state }} />
          <Summaries sessionId={sessionId} timelineId={shownTimelineId ?? timelines.data?.activeTimelineId ?? null} />
        </section>

        <SessionUsage sessionId={sessionId} timelineId={shownTimelineId ?? timelines.data?.activeTimelineId ?? null} window={window} />
      </div>
      <DialogFooter className="mx-0 mb-0 flex-col items-stretch gap-2 rounded-b-xl px-6 py-4 sm:flex-col">
        {save.isError ? <ProblemAlert message={messageOf(save.error)} /> : null}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {form.blocked ? <span className="mr-auto text-xs text-destructive">Fix the highlighted fields to save.</span> : null}
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="session-settings-form" disabled={save.isPending || form.blocked}>
            Save
          </Button>
        </div>
      </DialogFooter>
    </>
  );
}
