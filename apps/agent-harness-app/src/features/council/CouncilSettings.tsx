import { DEFAULT_PROJECT_AGENT } from "@agent-harness/client-sdk";
import { newId } from "@agent-harness/core/BrowserInput";
import { AiReasoningEffortSchema } from "@agent-harness/core/ModelSelection";
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { COUNCIL_BOARD_MAX_MEMBERS, COUNCIL_CONTEXT_LIMIT, COUNCIL_ID, CouncilCollection, DEFAULT_PRESET, MemberKind, builtInPreset, presetSchema } from "@agent-harness/plugin-council/Ui";
import type { Preset } from "@agent-harness/plugin-council/Ui";
import type { PluginRecord } from "@agent-harness/client-sdk";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useClient } from "../../client/ClientProvider";
import { messageOf } from "../../lib/Errors";
import { carryEffort, entryOf, isNonChatOffering } from "../chat/Models";
import { useOfferings } from "../models/Offerings";
import { CouncilMemberBoard, type BoardMember } from "./CouncilMemberBoard";
import { ModelPicker } from "../models/ModelPicker";
import { PersonalityPicker } from "../personalities/PersonalityPicker";
import { councilKeys, useCouncilPresets, useCouncilSettingsAvailable } from "./useCouncil";

function PresetEditor({ id, initial, saved, onSaved }: { readonly id: string; readonly initial: Preset; readonly saved: PluginRecord<Preset> | undefined; readonly onSaved: (id: string) => void }) {
  const client = useClient();
  const queries = useQueryClient();
  const models = useOfferings();
  const offerings = (models.data ?? []).filter((model) => !isNonChatOffering(model)).map(entryOf);
  const [draft, setDraft] = useState<Omit<Preset, "members"> & { members: BoardMember[] }>(() => ({
    ...initial,
    members: initial.members.map((definition, index) => ({ id: String(index), definition })),
  }));
  const [recordId, setRecordId] = useState(id);
  const preset = { ...draft, members: draft.members.map(({ definition }) => definition) };
  const parsed = presetSchema.safeParse(preset);
  const save = useMutation({ mutationFn: async () => {
    const data = presetSchema.parse(preset);
    const collection = client.pluginData.collection<Preset>(COUNCIL_ID, CouncilCollection.Presets);
    if (saved === undefined) await collection.create(data, { id: recordId.trim(), scopeKind: "user" });
    else await collection.update(saved.id, data, { scopeKind: "user", version: saved.version });
  }, onSuccess: async () => { await queries.invalidateQueries({ queryKey: councilKeys.presets }); onSaved(recordId.trim()); } });
  const reorder = (id: string, target: string) => {
    setDraft((current) => {
      const from = current.members.findIndex((member) => member.id === id);
      const to = current.members.findIndex((member) => member.id === target);
      const moved = current.members[from];
      if (moved === undefined || to < 0 || from === to) return current;
      const members = current.members.filter((member) => member.id !== id);
      members.splice(to, 0, moved);
      return { ...current, members };
    });
  };
  return <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); if (parsed.success && recordId.trim() !== "") save.mutate(); }}>
    <fieldset disabled={save.isPending} className="space-y-4">
      <label className="block space-y-1">Preset ID<Input aria-label="Council preset ID" value={recordId} disabled={id !== ""} required maxLength={80} onChange={(event) => setRecordId(event.target.value)} /></label>
      <label className="block space-y-1">Name<Input aria-label="Council preset name" value={draft.name} required maxLength={80} onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></label>
      <section aria-label="Ordered Council members" className="space-y-3">
        <h3 className="font-medium">Default members</h3>
        <p className="text-xs text-muted-foreground">Runs use the first N members in this order. Agent members run with read-only tools.</p>
        <CouncilMemberBoard members={draft.members} disabled={save.isPending} sessionRoster={false} chatModel=""
          onAdd={() => {
            const member = { id: newId(), definition: { kind: MemberKind.Agent, agentId: DEFAULT_PROJECT_AGENT } };
            setDraft({ ...draft, members: [...draft.members, member] });
          }}
          onRemove={(id) => {
            const members = draft.members.filter((member) => member.id !== id);
            const count = Math.min(draft.count, members.length);
            setDraft({ ...draft, members, count, minimumReplies: Math.min(draft.minimumReplies, count) });
          }}
          onChange={(id, definition) => setDraft({ ...draft, members: draft.members.map((member) => member.id === id ? { id, definition } : member) })}
          onMove={reorder} />
      </section>
      <div className="grid gap-3 sm:grid-cols-3">
        <label>Default count<Input aria-label="Council default count" type="number" min={1} max={Math.min(draft.members.length, COUNCIL_BOARD_MAX_MEMBERS)} value={draft.count} onChange={(event) => setDraft({ ...draft, count: Number(event.target.value) })} /></label>
        <label>Minimum replies<Input aria-label="Council minimum replies" type="number" min={1} max={draft.count} value={draft.minimumReplies} onChange={(event) => setDraft({ ...draft, minimumReplies: Number(event.target.value) })} /></label>
      </div>
      <div className="space-y-1">
        <p>Chair model</p>
        <ModelPicker ariaLabel="Council chair model" variant="popover" entries={offerings} value={draft.chair} emptyLabel="Choose a model" disabled={save.isPending}
          onChange={(chair) => {
            if (chair !== "" && chair !== draft.chair) setDraft({ ...draft, chair, chairReasoning: AiReasoningEffortSchema.safeParse(carryEffort(offerings.find((model) => model.address === chair), draft.chairReasoning ?? "")).data });
          }}
          reasoning={{
            value: draft.chairReasoning ?? "",
            onChange: (choice) => setDraft({ ...draft, chairReasoning: AiReasoningEffortSchema.safeParse(choice).data }),
            ...(draft.chairReasoning === undefined ? {} : { onReset: () => setDraft({ ...draft, chairReasoning: undefined }) }),
          }} />
      </div>
      <div className="space-y-1">
        <p>Chair personality</p>
        <PersonalityPicker value={draft.chairPersonality} inherit onChange={(chairPersonality) => setDraft({ ...draft, chairPersonality })} />
      </div>
      <label className="block">Shared instructions<Textarea aria-label="Council shared instructions" value={draft.sharedInstructions ?? ""} maxLength={COUNCIL_CONTEXT_LIMIT}
        onChange={(event) => setDraft({ ...draft, sharedInstructions: event.target.value })} /></label>
      <label className="block">Answer instructions<Textarea aria-label="Council answer instructions" value={draft.instructions} maxLength={2000} onChange={(event) => setDraft({ ...draft, instructions: event.target.value })} /></label>
      {!parsed.success ? <p role="alert" className="text-sm text-destructive">{parsed.error.issues[0]?.message}</p> : null}
      {save.isError ? <p role="alert" className="text-sm text-destructive">{messageOf(save.error)} Reload the preset before retrying if it changed elsewhere.</p> : null}
      <Button type="submit" disabled={!parsed.success || recordId.trim() === "" || save.isPending}>{save.isPending ? "Saving…" : "Save defaults"}</Button>
    </fieldset>
  </form>;
}

export function CouncilSettings() {
  const available = useCouncilSettingsAvailable();
  return available ? <CouncilSettingsBody /> : null;
}

function CouncilSettingsBody() {
  const presets = useCouncilPresets(true);
  const models = useOfferings();
  const [id, setId] = useState<string>(DEFAULT_PRESET);
  const saved = presets.data?.find((row) => row.id === id);
  const model = models.data?.find((offering) => !isNonChatOffering(offering))?.address;
  const initial = saved?.data ?? (model === undefined ? undefined : builtInPreset(id || DEFAULT_PRESET, model));
  const options = new Map(["ask", "plan", "code-plan", "code-review"].map((id) => [id, id]));
  for (const row of presets.data ?? []) options.set(row.id, row.data.name);
  return <div className="space-y-5 text-sm">
    <p>Save a preset to change its defaults. Composer choices apply to one run. Unsaved built-in presets use the chat model.</p>
    <Select value={id} onValueChange={(value) => { if (value !== null) setId(value); }}>
      <SelectTrigger aria-label="Edit Council preset">{id === "" ? "New preset" : options.get(id) ?? id}</SelectTrigger>
      <SelectContent alignItemWithTrigger={false}>
        {[...options].map(([key, name]) => <SelectItem key={key} value={key}>{name}</SelectItem>)}
        <SelectItem value="">New preset</SelectItem>
      </SelectContent>
    </Select>
    {presets.isPending || models.isPending ? <p role="status">Loading Council defaults…</p> : presets.isError || models.isError ? <p role="alert">Could not load Council settings. <button type="button" className="underline" onClick={() => { void presets.refetch(); void models.refetch(); }}>Retry</button></p> : initial === undefined ? <p>Enable a catalogue model to configure Council.</p> : <PresetEditor key={`${id}:${saved?.version ?? "builtin"}:${model}`} id={id} initial={initial} saved={saved} onSaved={setId} />}
  </div>;
}
