import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Play } from "lucide-react";
import type { MethodResult } from "@agent-harness/client-sdk";
import { HookSound, NotificationKind, SESSION_HOOK_NOTICES, type SessionHookNotice } from "@agent-harness/protocol/NotificationKinds";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { playHookSound, unlockHookSounds } from "../notifications/HookSounds";
import { SettingsCategory, SettingsGroup, SettingsRow } from "./Group";

const LABEL: Record<SessionHookNotice, string> = {
  [NotificationKind.SessionStarted]: "Session started",
  [NotificationKind.SessionClosed]: "Session closed",
  [NotificationKind.QuestionWaiting]: "Session asks a question",
  [NotificationKind.ApprovalNeeded]: "Session requests approval",
  [NotificationKind.TurnFinished]: "Turn finished",
  [NotificationKind.TurnFailed]: "Turn failed",
  [NotificationKind.SubagentStarted]: "Sub-agent started",
  [NotificationKind.SubagentQuestion]: "Sub-agent asks its parent",
  [NotificationKind.SubagentFinished]: "Sub-agent finished",
};

const SOUND_LABEL: Record<HookSound, string> = {
  [HookSound.Off]: "Off",
  [HookSound.Chime]: "Chime",
  [HookSound.Bell]: "Bell",
};

type ScriptRow = MethodResult<"notifications.hook_scripts.get">["scripts"][number];
const RUN_LABEL = { running: "Running", completed: "Completed", failed: "Failed", timed_out: "Timed out" } as const;

function ScriptEditor({ row }: { row: ScriptRow }) {
  const client = useClient();
  const cache = useQueryClient();
  const [executable, setExecutable] = useState(row.script?.executable ?? "");
  const [args, setArgs] = useState(row.script?.args.join("\n") ?? "");
  const save = useMutation({
    mutationFn: (script: ScriptRow["script"]) => client.notifications.hookScripts.set({ kind: row.kind, script }),
    onSuccess: (next) => cache.setQueryData(keys.notifications.hookScripts, next),
  });
  return (
    <details className="text-sm">
      <summary className="w-fit cursor-pointer text-muted-foreground">
        {row.script === null ? "Add script" : "Script settings"}
        {row.lastRun === null ? "" : ` · ${RUN_LABEL[row.lastRun.status]}`}
      </summary>
      <form className="mt-2 grid gap-2" onSubmit={(event) => {
        event.preventDefault();
        save.mutate({ executable: executable.trim(), args: args === "" ? [] : args.split(/\r?\n/) });
      }}>
        <label className="grid gap-1">
          Executable on the host
          <Input required value={executable} onChange={(event) => setExecutable(event.target.value)} />
        </label>
        <label className="grid gap-1">
          Arguments, one per line
          <textarea value={args} onChange={(event) => setArgs(event.target.value)} rows={2} className="resize-y rounded-md border bg-background px-2 py-1" />
        </label>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" type="submit" disabled={save.isPending || executable.trim() === ""}>Save script</Button>
          {row.script === null ? null : <Button size="sm" type="button" variant="outline" disabled={save.isPending} onClick={() => save.mutate(null)}>Remove script</Button>}
        </div>
        {save.error ? <p role="alert" className="text-destructive">{save.error.message}</p> : null}
      </form>
    </details>
  );
}

export function SessionHooksTab({ operator }: { operator: boolean }) {
  const client = useClient();
  const cache = useQueryClient();
  const preferences = useQuery({ queryKey: keys.notifications.settings, queryFn: () => client.notifications.settings.get({}) });
  const scripts = useQuery({
    queryKey: keys.notifications.hookScripts,
    queryFn: () => client.notifications.hookScripts.get({}),
    enabled: operator,
    retry: false,
  });
  const [previewError, setPreviewError] = useState(false);
  const save = useMutation({
    mutationFn: ({ kind, channels }: { kind: SessionHookNotice; channels: Record<string, boolean> }) =>
      client.notifications.settings.set({ preferences: { [kind]: channels } }),
    onSuccess: (next) => cache.setQueryData(keys.notifications.settings, next),
  });
  return (
    <SettingsCategory title="Session hooks" description="Choose which events show a desktop notification or play a sound when the session is out of focus.">
      {operator && scripts.data?.available ? <p className="px-1 text-sm text-muted-foreground">Scripts run on this host and receive event IDs and status as JSON on standard input.</p> : null}
      {operator && (scripts.isError || scripts.data?.available === false) ? <p className="px-1 text-sm text-muted-foreground">Script settings are unavailable on this host.</p> : null}
      {preferences.isPending ? <p role="status">Loading session hooks…</p> : null}
      {preferences.error || save.error ? <p role="alert" className="text-destructive">{(preferences.error ?? save.error)?.message}</p> : null}
      {previewError ? <p role="status" className="text-muted-foreground">Sound playback is unavailable.</p> : null}
      {preferences.data ? <SettingsGroup label="Session hook actions">{SESSION_HOOK_NOTICES.map((kind) => {
        const channels = preferences.data.preferences[kind];
        const sound = channels?.[HookSound.Bell] ? HookSound.Bell : channels?.[HookSound.Chime] ? HookSound.Chime : HookSound.Off;
        const script = scripts.data?.available ? scripts.data.scripts.find((row) => row.kind === kind) : undefined;
        return (
          <SettingsRow key={kind} label={LABEL[kind]} below={script && <ScriptEditor key={JSON.stringify(script.script)} row={script} />}>
            <label className="flex items-center gap-2 text-sm">
              <Switch
                aria-label={`Desktop notification for ${LABEL[kind]}`}
                checked={channels?.["os"] === true}
                disabled={save.isPending}
                onCheckedChange={(os) => save.mutate({ kind, channels: { os } })}
              />
              Desktop notification
            </label>
            <select
              aria-label={`Sound for ${LABEL[kind]}`}
              className="h-(--chrome-control-height) rounded-md border bg-background px-2 text-sm"
              disabled={save.isPending}
              value={sound}
              onChange={(event) => save.mutate({
                kind,
                channels: {
                  [HookSound.Chime]: event.target.value === HookSound.Chime,
                  [HookSound.Bell]: event.target.value === HookSound.Bell,
                },
              })}
            >
              {Object.values(HookSound).map((value) => <option key={value} value={value}>{SOUND_LABEL[value]}</option>)}
            </select>
            <Button type="button" variant="ghost" size="icon-sm" title="Preview sound" aria-label={`Preview sound for ${LABEL[kind]}`} disabled={sound === HookSound.Off} onClick={() => {
              setPreviewError(false);
              void unlockHookSounds().then(() => playHookSound(sound)).catch(() => setPreviewError(true));
            }}><Play aria-hidden="true" /></Button>
          </SettingsRow>
        );
      })}</SettingsGroup> : null}
    </SettingsCategory>
  );
}
