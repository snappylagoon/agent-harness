import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { PlusIcon, Trash2Icon, XIcon } from "lucide-react";
import { newId } from "@agent-harness/core/BrowserInput";
import { builtInPreset, COUNCIL_BOARD_MAX_MEMBERS, COUNCIL_CONTEXT_LIMIT, COUNCIL_READ_TOOLS, DEFAULT_PRESET, MemberKind, memberTools } from "@agent-harness/plugin-council/Ui";
import type { CouncilRoster, Member } from "@agent-harness/plugin-council/Ui";
import { Button } from "@/components/ui/button";
import { EntityPicker } from "@/components/ui/entity-picker";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";

import { useClient } from "../../client/ClientProvider";
import { CARD_SURFACE } from "../board/BoardParts";
import { ModelPicker } from "../models/ModelPicker";
import { useCouncilAvailable, useCouncilPresets } from "./useCouncil";

type BoardMember = { readonly id: string; readonly definition: Member };
type Board = { readonly members: readonly BoardMember[]; readonly chair: Member };
type CouncilSetup = { readonly id: string; readonly sessionId: string | null; readonly edited: Board | null };

const modelMember = (model: string): Member => ({ kind: MemberKind.Model, model });
const readyMember = (member: Member): boolean => member.kind === MemberKind.Model || member.agentId.trim() !== "";
const SKILL_LIMIT = 16;

export function useCouncilComposer(sessionId: string | null, model: string) {
  const available = useCouncilAvailable(sessionId);
  const [draft, setDraft] = useState<CouncilSetup | null>(null);
  const current = draft?.sessionId === sessionId ? draft : null;
  const presets = useCouncilPresets(available && current !== null);
  const preset = presets.data?.find((row) => row.id === DEFAULT_PRESET)?.data ?? builtInPreset(DEFAULT_PRESET, model)!;
  const board: Board | null = current?.edited ?? (current === null || !presets.isSuccess ? null : {
    members: preset.members.slice(0, Math.min(preset.count, COUNCIL_BOARD_MAX_MEMBERS)).map((definition, index) => ({ id: String(index), definition })),
    chair: modelMember(preset.chair),
  });
  const roster: CouncilRoster | null = board === null ? null : {
    members: board.members.map(({ definition }) => definition),
    chair: board.chair,
  };
  const ready = roster !== null && roster.members.length > 0 && roster.members.every(readyMember) && readyMember(roster.chair);
  const update = (change: (board: Board) => Board): void => {
    if (board === null) return;
    setDraft((latest) => latest === null || latest.id !== current?.id ? latest : { ...latest, edited: change(latest.edited ?? board) });
  };
  return {
    available, presets, board, ready,
    setup: current === null ? null : { id: current.id, roster },
    reset: () => setDraft(null),
    open: () => {
      if (current !== null) return false;
      setDraft({ id: newId(), sessionId, edited: null });
      return true;
    },
    add: () => {
      const member = { id: newId(), definition: modelMember(model) };
      update((value) => value.members.length === COUNCIL_BOARD_MAX_MEMBERS ? value : { ...value, members: [...value.members, member] });
    },
    remove: (id: string) => update((value) => ({ ...value, members: value.members.filter((member) => member.id !== id) })),
    edit: (id: string, definition: Member) => update((value) => ({ ...value, members: value.members.map((member) => member.id === id ? { id, definition } : member) })),
    editChair: (chair: Member) => update((value) => ({ ...value, chair })),
  };
}

export function CouncilComposerControls({ council, disabled }: { readonly council: ReturnType<typeof useCouncilComposer>; readonly disabled: boolean }) {
  const { board, presets } = council;
  return (
    <section aria-label="Council configuration" className="min-w-0 p-3">
      <div className="flex items-center justify-between gap-2 pb-2">
        <h2 className="text-sm font-medium">Council</h2>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="Cancel Council setup" disabled={disabled} onClick={council.reset}><XIcon aria-hidden /></Button>
      </div>
      {board === null ? (
        presets.isError ? <div role="alert" className="flex items-center gap-2">Could not load Council defaults. <Button type="button" variant="outline" size="sm" onClick={() => void presets.refetch()}>Retry</Button></div> : <p role="status" className="text-muted-foreground">Loading Council defaults</p>
      ) : (
        <>
          <div className="flex min-w-0 items-stretch gap-2 overflow-x-auto pb-2" role="region" aria-label="Council members" tabIndex={0} data-slot="council-board">
            {board.members.map(({ id, definition }, index) => (
              <AgentCard
                key={id}
                title={definition.role ?? `Member ${index + 1}`}
                member={definition}
                onChange={(next) => council.edit(id, next)}
                onRemove={() => council.remove(id)}
                disabled={disabled}
              />
            ))}
            {board.members.length < COUNCIL_BOARD_MAX_MEMBERS ? (
              <Button type="button" variant="outline" className="min-h-full w-36 shrink-0 self-stretch border-dashed" disabled={disabled} onClick={council.add}><PlusIcon aria-hidden /> Add member</Button>
            ) : null}
          </div>
          <div className="border-t pt-2" data-slot="council-chair">
            <AgentCard title="Chair" member={board.chair} onChange={council.editChair} disabled={disabled} />
          </div>
        </>
      )}
    </section>
  );
}

type AgentCardProps = {
  readonly title: string;
  readonly member: Member;
  readonly onChange: (member: Member) => void;
  readonly onRemove?: () => void;
  readonly disabled: boolean;
};

function AgentCard({ title, member, onChange, onRemove, disabled }: AgentCardProps) {
  const tools = memberTools(member);
  const switchKind = (kind: string) => {
    const { role, systemPrompt, skills, tools: selectedTools } = member;
    const shared = { role, systemPrompt, skills, tools: selectedTools };
    onChange(kind === MemberKind.Agent
      ? { kind: MemberKind.Agent, agentId: "", model: member.model || undefined, ...shared }
      : { ...modelMember(member.model ?? ""), ...shared });
  };

  return (
    <fieldset aria-label={title} className={`${CARD_SURFACE} min-w-0 ${onRemove === undefined ? "" : "w-56 shrink-0"}`}>
      <div className="flex min-h-7 min-w-0 items-center justify-between gap-1">
        <h3 className="truncate font-medium">{title}</h3>
        {onRemove === undefined ? null : <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${title}`} disabled={disabled} onClick={onRemove}><Trash2Icon aria-hidden /></Button>}
      </div>
      <div className={`grid min-w-0 gap-2 ${onRemove === undefined ? "grid-cols-1 sm:grid-cols-2 lg:grid-cols-4" : ""}`}>
        <div className="flex min-w-0 flex-col gap-1">
          <NativeSelect className="w-full" aria-label="Agent type" size="sm" value={member.kind} disabled={disabled} onChange={(event) => switchKind(event.target.value)}>
            <option value={MemberKind.Model}>Model</option>
            <option value={MemberKind.Agent}>Catalog agent</option>
          </NativeSelect>
          {member.kind === MemberKind.Agent ? (
            <EntityPicker kind="agents" ariaLabel="Catalog agent" variant="popover" value={member.agentId || null} disabled={disabled} onChange={(agentId) => onChange({ ...member, agentId })} />
          ) : null}
          <ModelPicker ariaLabel="Model" variant="popover" emptyLabel={member.kind === MemberKind.Agent ? "Agent default" : "Chat model"} value={member.model ?? ""} disabled={disabled} onChange={(model) => onChange(member.kind === MemberKind.Agent ? { ...member, model: model || undefined } : { ...member, model })} />
        </div>
        <SystemPrompt member={member} disabled={disabled} onChange={(systemPrompt) => onChange({ ...member, systemPrompt })} />
        <div className="min-w-0">
          <EntityPicker kind="skills" multiple ariaLabel="Skills" placeholder="Skills" value={member.skills ?? []} disabled={disabled} onChange={(skills) => { if (skills.length <= SKILL_LIMIT) onChange({ ...member, skills }); }} />
        </div>
        <details className="min-w-0 rounded-md border px-2 py-1.5">
          <summary className="cursor-pointer">Tools{tools.length === 0 ? "" : ` (${tools.length})`}</summary>
          {COUNCIL_READ_TOOLS.map((tool) => (
            <label key={tool} className="flex items-center gap-2 py-0.5">
              <input type="checkbox" checked={tools.includes(tool)} disabled={disabled} onChange={(event) => onChange({ ...member, tools: event.target.checked ? [...tools, tool] : tools.filter((item) => item !== tool) })} />
              {tool}
            </label>
          ))}
        </details>
      </div>
    </fieldset>
  );
}

function SystemPrompt({ member, disabled, onChange }: { readonly member: Member; readonly disabled: boolean; readonly onChange: (prompt: string | undefined) => void }) {
  const client = useClient();
  const [source, setSource] = useState<string | null>(null);
  const agent = useQuery({
    queryKey: ["agents", "get", source],
    enabled: source !== null,
    retry: false,
    queryFn: async () => (await client.agents.get({ agentId: source! })).agent,
  });
  const text = agent.data?.definition["instructions"];
  const canCopy = typeof text === "string" && text.length <= COUNCIL_CONTEXT_LIMIT;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <NativeSelect className="w-full" aria-label="System prompt" size="sm" value={member.systemPrompt === undefined ? "default" : "custom"} disabled={disabled} onChange={(event) => onChange(event.target.value === "default" ? undefined : "")}>
        <option value="default">Default prompt</option>
        <option value="custom">Custom prompt</option>
      </NativeSelect>
      {member.systemPrompt === undefined ? null : (
        <>
          <Textarea aria-label="Custom system prompt" rows={2} maxLength={COUNCIL_CONTEXT_LIMIT} value={member.systemPrompt} disabled={disabled} onChange={(event) => onChange(event.target.value)} />
          <EntityPicker kind="agents" ariaLabel="Copy prompt from agent" placeholder="Copy from agent" variant="popover" value={source} disabled={disabled} onChange={setSource} />
          {source === null ? null : canCopy ? (
            <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => { onChange(text); setSource(null); }}>Copy prompt</Button>
          ) : agent.isPending ? (
            <span role="status" className="text-muted-foreground">Loading agent prompt</span>
          ) : (
            <span role="status" className="text-muted-foreground">This agent has no available inline prompt</span>
          )}
        </>
      )}
    </div>
  );
}
