import { useState } from "react";
import { PlusIcon, Trash2Icon, XIcon } from "lucide-react";
import { newId } from "@agent-harness/core/BrowserInput";
import { builtInPreset, COUNCIL_BOARD_MAX_MEMBERS, DEFAULT_PRESET, MemberKind } from "@agent-harness/plugin-council/Ui";
import type { CouncilRoster, Member } from "@agent-harness/plugin-council/Ui";
import { Button } from "@/components/ui/button";
import { EntityPicker } from "@/components/ui/entity-picker";
import { FadeScroll } from "@/components/ui/fade-scroll";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";

import { CARD_FRAME, COLUMN_BACKGROUND } from "../board/BoardParts";
import { ModelPicker } from "../models/ModelPicker";
import { useCouncilAvailable, useCouncilPresets } from "./useCouncil";
import { CouncilPromptPicker } from "./CouncilPromptPicker";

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
          <FadeScroll axis="x" className="flex min-w-0 items-stretch gap-2 overflow-x-auto pb-2" role="region" aria-label="Council members" tabIndex={0} data-slot="council-board">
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
          </FadeScroll>
          <div data-slot="council-chair">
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
  const horizontal = onRemove === undefined;
  const switchKind = (kind: string) => {
    const { role, systemPrompt, skills, tools } = member;
    const shared = { role, systemPrompt, skills, tools };
    onChange(kind === MemberKind.Agent
      ? { kind: MemberKind.Agent, agentId: "", model: member.model || undefined, ...shared }
      : { ...modelMember(member.model ?? ""), ...shared });
  };

  return (
    <fieldset aria-label={title} className={`${CARD_FRAME} ${COLUMN_BACKGROUND} min-w-0 ${onRemove === undefined ? "" : "w-56 shrink-0"}`}>
      <div className="flex min-h-7 min-w-0 items-center justify-between gap-1">
        <h3 className="truncate font-medium">{title}</h3>
        {onRemove === undefined ? null : <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${title}`} disabled={disabled} onClick={onRemove}><Trash2Icon aria-hidden /></Button>}
      </div>
      <div className={`grid min-w-0 gap-2 ${horizontal ? "grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] items-start" : ""}`}>
        <div className={horizontal ? "contents" : "flex min-w-0 flex-col gap-1"}>
          <Select value={member.kind} disabled={disabled} onValueChange={(kind) => { if (kind !== null) switchKind(kind); }}>
            <SelectTrigger className="w-full min-w-0" aria-label="Agent type">{member.kind === MemberKind.Agent ? "Catalog agent" : "Model"}</SelectTrigger>
            <SelectContent alignItemWithTrigger={false}>
              <SelectItem value={MemberKind.Model}>Model</SelectItem>
              <SelectItem value={MemberKind.Agent}>Catalog agent</SelectItem>
            </SelectContent>
          </Select>
          {member.kind === MemberKind.Agent ? (
            <EntityPicker kind="agents" ariaLabel="Catalog agent" variant="popover" value={member.agentId || null} disabled={disabled} onChange={(agentId) => onChange({ ...member, agentId })} />
          ) : null}
          <ModelPicker ariaLabel="Model" variant="popover" emptyLabel={member.kind === MemberKind.Agent ? "Agent default" : "Chat model"} value={member.model ?? ""} disabled={disabled} onChange={(model) => onChange(member.kind === MemberKind.Agent ? { ...member, model: model || undefined } : { ...member, model })} />
        </div>
        <CouncilPromptPicker title={title} prompt={member.systemPrompt} disabled={disabled} onChange={(systemPrompt) => onChange({ ...member, systemPrompt })} />
        <div className="min-w-0">
          <EntityPicker kind="skills" variant="popover" multiple ariaLabel="Skills" placeholder="Skills" value={member.skills ?? []} disabled={disabled} onChange={(skills) => { if (skills.length <= SKILL_LIMIT) onChange({ ...member, skills }); }} />
        </div>
      </div>
    </fieldset>
  );
}
