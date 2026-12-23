import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FolderOpen, Play, TerminalIcon } from "lucide-react";
import type { MethodResult } from "@agent-harness/client-sdk";
import { hasDefaultSound, HOOK_SOUND_CHANNELS, HookSound, NotificationKind, playsSoundWhenFocused, selectedHookSound, SESSION_HOOK_NOTICES, SOUND_WHEN_FOCUSED_CHANNEL, type SessionHookNotice } from "@agent-harness/protocol/NotificationKinds";

import { Button } from "@/components/ui/button";
import { ChoiceSelect } from "@/components/ui/choice-select";
import { Disclosure } from "@/components/ui/disclosure";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { native } from "../../native/Native";
import { playHookSound } from "../notifications/HookSounds";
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
  [HookSound.Default]: "Default",
  [HookSound.Chime]: "Chime",
  [HookSound.Bell]: "Bell",
  [HookSound.Custom]: "Custom sound",
};

function SoundPicker({ kind, sound, disabled, save }: {
  kind: SessionHookNotice;
  sound: HookSound;
  disabled: boolean;
  save: (sound: HookSound) => Promise<unknown>;
}) {
  const cache = useQueryClient();
  const desktop = native.hookAudio();
  const fileKey = ["hook-sound-file", kind] as const;
  const file = useQuery({ queryKey: fileKey, queryFn: () => desktop!.file(kind), enabled: desktop !== undefined, retry: false });
  const preview = useMutation({ mutationFn: () => playHookSound(kind, sound, true) });
  const browse = useMutation({
    mutationFn: async () => {
      const name = await desktop!.importFile(kind);
      if (name === null) return;
      cache.setQueryData(fileKey, name);
      await save(HookSound.Custom);
    },
  });
  const error = browse.error ?? preview.error ?? (sound === HookSound.Custom ? file.error : null);
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex flex-wrap items-center justify-end gap-1">
        <ChoiceSelect
          aria-label={`Sound for ${LABEL[kind]}`}
          className="max-w-48"
          disabled={disabled || browse.isPending}
          value={sound}
          onChange={(next) => {
            preview.reset();
            void save(next).catch(() => undefined);
          }}
          options={Object.values(HookSound).filter((value) => {
            if (value === HookSound.Default) return hasDefaultSound(kind) || sound === value;
            if (value === HookSound.Custom) return Boolean(file.data) || sound === value;
            return true;
          }).map((value) => ({ value, label: value === HookSound.Custom ? file.data ?? SOUND_LABEL[value] : SOUND_LABEL[value] }))}
        />
        {desktop === undefined ? null : (
          <Button type="button" variant="ghost" size="icon-sm" title="Browse for a sound" aria-label={`Browse for a sound for ${LABEL[kind]}`} disabled={disabled || browse.isPending} onClick={() => {
            preview.reset();
            browse.mutate();
          }}><FolderOpen aria-hidden="true" /></Button>
        )}
        <Button type="button" variant="ghost" size="icon-sm" title="Preview sound" aria-label={`Preview sound for ${LABEL[kind]}`} disabled={sound === HookSound.Off || browse.isPending} onClick={() => preview.mutate()}><Play aria-hidden="true" /></Button>
      </div>
      {error ? <span role="alert" className="max-w-52 text-right text-xs text-destructive">{messageOf(error)}</span> : null}
    </div>
  );
}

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
    <Disclosure icon={TerminalIcon} title={row.script === null ? "Add script" : "Script"} hint={row.lastRun === null ? undefined : RUN_LABEL[row.lastRun.status]}>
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
          <Textarea value={args} onChange={(event) => setArgs(event.target.value)} rows={2} className="resize-y rounded-md border bg-background px-2 py-1" />
        </label>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" type="submit" disabled={save.isPending || executable.trim() === ""}>Save script</Button>
          {row.script === null ? null : <Button size="sm" type="button" variant="outline" disabled={save.isPending} onClick={() => save.mutate(null)}>Remove script</Button>}
        </div>
        {save.error ? <p role="alert" className="text-destructive">{save.error.message}</p> : null}
      </form>
    </Disclosure>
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
  const save = useMutation({
    mutationFn: ({ kind, channels }: { kind: SessionHookNotice; channels: Record<string, boolean> }) =>
      client.notifications.settings.set({ preferences: { [kind]: channels } }),
    onSuccess: (next) => cache.setQueryData(keys.notifications.settings, next),
  });
  const saveAll = useMutation({
    mutationFn: (preferences: Record<string, Record<string, boolean>>) =>
      client.notifications.settings.set({ preferences }),
    onSuccess: (next) => cache.setQueryData(keys.notifications.settings, next),
  });
  const saving = save.isPending || saveAll.isPending;
  const playWhenFocusedAll = preferences.data !== undefined && SESSION_HOOK_NOTICES.every((kind) => playsSoundWhenFocused(preferences.data.preferences[kind]));
  return (
    <SettingsCategory title="Session hooks" description="Choose which events show a desktop notification or play a sound. Desktop notifications wait until the session is out of focus. Sounds also play while you view it where When focused is on.">
      {operator && scripts.data?.available ? <p className="px-1 text-sm text-muted-foreground">Scripts run on this host and receive event IDs and status as JSON on standard input.</p> : null}
      {operator && (scripts.isError || scripts.data?.available === false) ? <p className="px-1 text-sm text-muted-foreground">Script settings are unavailable on this host.</p> : null}
      {preferences.isPending ? <p role="status">Loading session hooks…</p> : null}
      {preferences.error || save.error || saveAll.error ? <p role="alert" className="text-destructive">{(preferences.error ?? save.error ?? saveAll.error)?.message}</p> : null}
      {preferences.data ? (
        <>
          <SettingsGroup label="Audio playback">
            <SettingsRow
              label="Play sounds while focused"
              description="Play session hook sounds even when the session is open and focused in this window. Desktop notifications still wait until the session is out of focus."
            >
              <Switch
                aria-label="Play sounds while focused"
                checked={playWhenFocusedAll}
                disabled={saving}
                onCheckedChange={(enabled) => saveAll.mutate(
                  Object.fromEntries(SESSION_HOOK_NOTICES.map((kind) => [kind, { [SOUND_WHEN_FOCUSED_CHANNEL]: enabled }])),
                )}
              />
            </SettingsRow>
          </SettingsGroup>
          <SettingsGroup label="Session hook actions">{SESSION_HOOK_NOTICES.map((kind) => {
            const channels = preferences.data.preferences[kind];
            const sound = selectedHookSound(channels);
            const focusedSound = playsSoundWhenFocused(channels);
            const script = scripts.data?.available ? scripts.data.scripts.find((row) => row.kind === kind) : undefined;
            return (
              <SettingsRow key={kind} label={LABEL[kind]} below={script && <ScriptEditor key={JSON.stringify(script.script)} row={script} />}>
                <label className="flex items-center gap-2 text-sm">
                  <Switch
                    aria-label={`Desktop notification for ${LABEL[kind]}`}
                    checked={channels?.["os"] === true}
                    disabled={saving}
                    onCheckedChange={(os) => save.mutate({ kind, channels: { os } })}
                  />
                  Desktop notification
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <Switch
                    aria-label={`Play sound when focused for ${LABEL[kind]}`}
                    checked={focusedSound}
                    disabled={saving || sound === HookSound.Off}
                    onCheckedChange={(enabled) => save.mutate({ kind, channels: { [SOUND_WHEN_FOCUSED_CHANNEL]: enabled } })}
                  />
                  When focused
                </label>
                <SoundPicker kind={kind} sound={sound} disabled={saving} save={(picked) => save.mutateAsync({
                  kind,
                  channels: Object.fromEntries(HOOK_SOUND_CHANNELS.map((channel) => [channel, picked === channel])),
                })} />
              </SettingsRow>
            );
          })}</SettingsGroup>
        </>
      ) : null}
    </SettingsCategory>
  );
}
