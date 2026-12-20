import { DEFAULT_PROJECT_AGENT } from "@agent-harness/client-sdk";
import { useEffect, useState } from "react";
import { PlusIcon, Trash2Icon, XIcon } from "lucide-react";
import { newId } from "@agent-harness/core/BrowserInput";
import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { builtInPreset, COUNCIL_BOARD_MAX_MEMBERS, COUNCIL_CONTEXT_LIMIT, DEFAULT_PRESET, MemberKind } from "@agent-harness/plugin-council/Ui";
import type { CouncilRoster, Member } from "@agent-harness/plugin-council/Ui";
import { Button } from "@/components/ui/button";
import { EntityPicker } from "@/components/ui/entity-picker";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { PersonalityPicker } from "../personalities/PersonalityPicker";
import { FadeScroll } from "@/components/ui/fade-scroll";

import { CARD_FRAME, COLUMN_BACKGROUND } from "../board/BoardParts";
import { AgentAvatar } from "../chat/AgentAvatar";
import { SkillIcon } from "../kinds/KindIcons";
import { useCouncilAvailable, useCouncilPresets, useCouncilRoster } from "./useCouncil";
import { CouncilModelPicker } from "./CouncilModelPicker";
import { CouncilPromptPicker } from "./CouncilPromptPicker";
import { CouncilBoardPresets } from "./CouncilBoardPresets";

type BoardMember = { readonly id: string; readonly definition: Member };
type Board = Omit<CouncilRoster, "members"> & { readonly members: readonly BoardMember[] };
type CouncilSetup = { readonly id: string; readonly sessionId: string | null; readonly sessionRoster: boolean; readonly edited: Board | null };

const defaultCouncilAgent: Member = { kind: MemberKind.Agent, agentId: DEFAULT_PROJECT_AGENT, harness: HARNESS_NAME };
const CUSTOM_AGENT = { id: ":custom", label: "Custom", searchText: "Custom" };
const readyMember = (member: Member): boolean => member.kind === MemberKind.Model || member.agentId.trim() !== "";
const SKILL_LIMIT = 16;

function restoreMember(member: Member, session: boolean): Member {
  if (!session) return member;
  const { tools: _tools, ...definition } = member;
  return { ...definition, harness: definition.harness ?? HARNESS_NAME };
}

export function useCouncilComposer(sessionId: string | null, model: string, sessionRoster = false) {
  const available = useCouncilAvailable(sessionId);
  const [draft, setDraft] = useState<CouncilSetup | null>(null);
  useEffect(() => {
    if (sessionRoster && sessionId === null) setDraft({ id: newId(), sessionId, sessionRoster, edited: null });
  }, [sessionRoster, sessionId]);
  const current = draft?.sessionId === sessionId && draft.sessionRoster === sessionRoster ? draft : null;
  const presets = useCouncilPresets(available && current !== null);
  const saved = useCouncilRoster(sessionId, available && current !== null && sessionRoster);
  const storedPreset = presets.data?.find((row) => row.id === DEFAULT_PRESET)?.data;
  const preset = storedPreset ?? builtInPreset(DEFAULT_PRESET, model)!;
  const needsSaved = sessionRoster && sessionId !== null;
  const source = saved.data ?? {
    members: preset.members.slice(0, Math.min(preset.count, COUNCIL_BOARD_MAX_MEMBERS)).map((member) =>
      storedPreset === undefined ? { ...defaultCouncilAgent, role: member.role, personality: member.personality } : member),
    chair: {
      ...defaultCouncilAgent, personality: preset.chairPersonality,
      ...(storedPreset === undefined ? {} : { model: preset.chair, reasoning: preset.chairReasoning }),
    },
    sharedInstructions: preset.sharedInstructions,
    synthesisInstructions: storedPreset?.instructions,
    minimumReplies: storedPreset?.minimumReplies,
  };
  const defaultsQuery = needsSaved && (!saved.isSuccess || saved.data !== null) ? saved : presets;
  const defaults = !defaultsQuery.isSuccess ? null : {
    ...source,
    members: source.members.map((definition, index) => ({ id: String(index), definition: restoreMember(definition, sessionRoster) })),
    chair: restoreMember(source.chair, sessionRoster),
  };
  const board: Board | null = current?.edited ?? (current === null ? null : defaults);
  const roster: CouncilRoster | null = board === null ? null : {
    members: board.members.map(({ definition }) => definition),
    chair: board.chair,
    ...(board.sharedInstructions === undefined ? {} : { sharedInstructions: board.sharedInstructions.trim() }),
    ...(board.synthesisInstructions === undefined ? {} : { synthesisInstructions: board.synthesisInstructions }),
    ...(board.minimumReplies === undefined || board.members.length === 0 ? {} : { minimumReplies: Math.min(board.members.length, board.minimumReplies) }),
  };
  const ready = roster !== null && roster.members.length > 0 && roster.members.every(readyMember) && readyMember(roster.chair);
  const update = (change: (board: Board) => Board): void => {
    if (board === null) return;
    setDraft((latest) => latest === null || latest.id !== current?.id ? latest : { ...latest, edited: change(latest.edited ?? board) });
  };
  return {
    available, sessionRoster, chatModel: model, defaults: defaultsQuery, board, ready,
    setup: current === null ? null : { id: current.id, roster },
    reset: () => setDraft(null),
    open: () => {
      if (current !== null) return false;
      setDraft({ id: newId(), sessionId, sessionRoster, edited: null });
      return true;
    },
    add: () => {
      const member = { id: newId(), definition: defaultCouncilAgent };
      update((value) => value.members.length === COUNCIL_BOARD_MAX_MEMBERS ? value : { ...value, members: [...value.members, member] });
    },
    remove: (id: string) => update((value) => ({ ...value, members: value.members.filter((member) => member.id !== id) })),
    edit: (id: string, definition: Member) => update((value) => ({ ...value, members: value.members.map((member) => member.id === id ? { id, definition } : member) })),
    editChair: (chair: Member) => update((value) => ({ ...value, chair })),
    editGuidance: (sharedInstructions: string) => update((value) => ({ ...value, sharedInstructions })),
    loadPreset: (preset: CouncilRoster) => {
      const edited = {
        ...preset,
        members: preset.members.map((member) => ({ id: newId(), definition: restoreMember(member, sessionRoster) })),
        chair: restoreMember(preset.chair, sessionRoster),
      };
      setDraft((latest) => latest === null || latest.id !== current?.id ? latest : { ...latest, edited });
    },
  };
}

export function CouncilComposerControls({ council, disabled, onSave }: { readonly council: ReturnType<typeof useCouncilComposer>; readonly disabled: boolean; readonly onSave?: () => void }) {
  const { board, defaults, sessionRoster } = council;
  const [guidance, setGuidance] = useState<string | null>(null);
  return (
    <section aria-label="Council configuration" className="min-w-0 p-3">
      <div className="flex items-center justify-between gap-2 pb-2">
        <h2 className="text-sm font-medium">Council</h2>
        <div className="flex items-center gap-2">
          {board === null ? null : <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={() => setGuidance(board.sharedInstructions ?? "")}>Guidance</Button>}
          <CouncilBoardPresets roster={council.ready ? council.setup?.roster ?? null : null} disabled={disabled} onLoad={council.loadPreset} />
          {onSave === undefined ? null : <Button type="button" variant="outline" size="sm" disabled={disabled || !council.ready} onClick={onSave}>Save members</Button>}
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Cancel Council setup" disabled={disabled} onClick={council.reset}><XIcon aria-hidden /></Button>
        </div>
      </div>
      {board === null ? (
        defaults.isError ? <div role="alert" className="flex items-center gap-2">Could not load Council configuration. <Button type="button" variant="outline" size="sm" onClick={() => void defaults.refetch()}>Retry</Button></div> : <p role="status" className="text-muted-foreground">Loading Council configuration</p>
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
                sessionRoster={sessionRoster} chatModel={council.chatModel}
              />
            ))}
            {board.members.length < COUNCIL_BOARD_MAX_MEMBERS ? (
              <Button type="button" variant="outline" className="h-auto min-h-24 w-36 shrink-0 self-stretch justify-center border-dashed" disabled={disabled} onClick={council.add}><PlusIcon aria-hidden /> Add member</Button>
            ) : null}
          </FadeScroll>
          <div data-slot="council-chair">
            <AgentCard title="Chair" member={board.chair} onChange={council.editChair} disabled={disabled} sessionRoster={sessionRoster} chatModel={council.chatModel} />
          </div>
        </>
      )}
      {guidance === null ? null : <Dialog open onOpenChange={(open) => { if (!open) setGuidance(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Council guidance</DialogTitle>
            <DialogDescription>Instructions shared by every member and the chair.</DialogDescription>
          </DialogHeader>
          <Textarea aria-label="Shared instructions" value={guidance} maxLength={COUNCIL_CONTEXT_LIMIT} rows={6} onChange={(event) => setGuidance(event.target.value)} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setGuidance(null)}>Cancel</Button>
            <Button type="button" onClick={() => { council.editGuidance(guidance.trim()); setGuidance(null); }}>Save guidance</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>}
    </section>
  );
}
type AgentCardProps = {
  readonly title: string;
  readonly member: Member;
  readonly onChange: (member: Member) => void;
  readonly onRemove?: () => void;
  readonly disabled: boolean;
  readonly sessionRoster: boolean;
  readonly chatModel: string;
};

function AgentCard({ title, member, onChange, onRemove, disabled, sessionRoster, chatModel }: AgentCardProps) {
  const horizontal = onRemove === undefined;
  const agentId = member.kind === MemberKind.Agent ? member.agentId : null;
  const selected = agentId ?? CUSTOM_AGENT.id;
  const harness = member.harness ?? HARNESS_NAME;
  const chooseAgent = (next: string) => {
    if (next === selected) return;
    const { role, personality } = member;
    onChange(next === CUSTOM_AGENT.id
      ? { kind: MemberKind.Model, model: "", role, harness, personality }
      : { kind: MemberKind.Agent, agentId: next, role, harness, personality });
  };
  return (
    <fieldset aria-label={title} className={`${CARD_FRAME} ${COLUMN_BACKGROUND} min-w-0 ${onRemove === undefined ? "" : "w-56 shrink-0"}`}>
      <div className="flex min-h-7 min-w-0 items-center justify-between gap-1">
        {horizontal ? <h3 className="shrink-0 pr-2 font-medium">Chair</h3> : null}
        <div className={horizontal ? "w-56 min-w-0" : "min-w-0 flex-1"}>
          <EntityPicker kind="agents" ariaLabel="Choose agent" variant="popover" value={selected} disabled={disabled}
            extraItems={[CUSTOM_AGENT]}
            leading={<AgentAvatar agentRef={agentId ?? ""} />}
            {...(agentId === null && !horizontal ? { selectedLabel: title } : {})}
            onChange={chooseAgent}
          />
        </div>
        {onRemove === undefined ? null : <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${title}`} disabled={disabled} onClick={onRemove}><Trash2Icon aria-hidden /></Button>}
      </div>
      <div className={`grid min-w-0 gap-2 ${horizontal ? "grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] items-start" : ""}`}>
        <CouncilModelPicker member={member} onChange={onChange} disabled={disabled}
          chatModel={chatModel} defaultLabel={sessionRoster ? "Default model" : "Chat model"} />
        <PersonalityPicker value={member.personality} inherit={agentId !== null} disabled={disabled} onChange={(personality) => onChange({ ...member, personality })} />
        {agentId === null ? <>
          <CouncilPromptPicker title={title} prompt={member.systemPrompt} disabled={disabled} onChange={(systemPrompt) => onChange({ ...member, systemPrompt })} />
          <EntityPicker kind="skills" variant="popover" multiple ariaLabel="Skills" placeholder="Skills" leading={<SkillIcon aria-hidden className="text-muted-foreground" />} value={member.skills ?? []} disabled={disabled} onChange={(skills) => { if (skills.length <= SKILL_LIMIT) onChange({ ...member, skills }); }} />
        </> : null}
      </div>
    </fieldset>
  );
}
