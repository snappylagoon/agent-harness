import { useEffect, useState } from "react";
import { ChevronDownIcon, PlusIcon, TerminalIcon, Trash2Icon, XIcon } from "lucide-react";
import { newId } from "@agent-harness/core/BrowserInput";
import { HARNESS_IDS } from "@agent-harness/core/Harnesses";
import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { builtInPreset, COUNCIL_BOARD_MAX_MEMBERS, DEFAULT_PRESET, MemberKind } from "@agent-harness/plugin-council/Ui";
import type { CouncilRoster, Member } from "@agent-harness/plugin-council/Ui";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { EntityPicker } from "@/components/ui/entity-picker";
import { FadeScroll } from "@/components/ui/fade-scroll";

import { CARD_FRAME, COLUMN_BACKGROUND } from "../board/BoardParts";
import { AgentAvatar } from "../chat/AgentAvatar";
import { harnessEntries } from "../chat/Models";
import { harnessModelRows } from "../chat/HarnessSelectorModel";
import { SkillIcon } from "../kinds/KindIcons";
import { ModelPicker } from "../models/ModelPicker";
import { useHarnessModels } from "../models/UseHarnessModels";
import { useCouncilAvailable, useCouncilPresets, useCouncilRoster } from "./useCouncil";
import { CouncilPromptPicker } from "./CouncilPromptPicker";
import { CouncilBoardPresets } from "./CouncilBoardPresets";
import { harnessChoices } from "../sessions/HarnessChoices";
import { useHarnessStatus } from "../settings/UseHarnessStatus";

type BoardMember = { readonly id: string; readonly definition: Member };
type Board = { readonly members: readonly BoardMember[]; readonly chair: Member };
type CouncilSetup = { readonly id: string; readonly sessionId: string | null; readonly sessionRoster: boolean; readonly edited: Board | null };

const modelMember = (model: string): Member => ({ kind: MemberKind.Model, model });
const customMember: Member = { kind: MemberKind.Model, model: "", harness: HARNESS_NAME };
const CUSTOM_AGENT = { id: ":custom", label: "Custom", searchText: "Custom" };
type AgentHarnessId = typeof HARNESS_NAME | (typeof HARNESS_IDS)[number];
const readyMember = (member: Member): boolean => member.kind === MemberKind.Model || member.agentId.trim() !== "";
const SKILL_LIMIT = 16;

function catalogOverrides(member: Member): Member {
  if (member.kind === MemberKind.Model) return member;
  const { agentId, role, model, harness } = member;
  return { kind: MemberKind.Agent, agentId, role, model, harness: harness ?? HARNESS_NAME };
}

export function useCouncilComposer(sessionId: string | null, model: string, sessionRoster = false) {
  const available = useCouncilAvailable(sessionId);
  const [draft, setDraft] = useState<CouncilSetup | null>(null);
  useEffect(() => {
    if (sessionRoster && sessionId === null) setDraft({ id: newId(), sessionId, sessionRoster, edited: null });
  }, [sessionRoster, sessionId]);
  const current = draft?.sessionId === sessionId && draft.sessionRoster === sessionRoster ? draft : null;
  const presets = useCouncilPresets(available && current !== null && !sessionRoster);
  const saved = useCouncilRoster(sessionId, available && current !== null && sessionRoster);
  const preset = presets.data?.find((row) => row.id === DEFAULT_PRESET)?.data ?? builtInPreset(DEFAULT_PRESET, model)!;
  const defaults = sessionRoster ? (sessionId !== null && !saved.isSuccess ? null : {
    members: (saved.data?.members ?? [customMember]).map((definition, index) => ({ id: String(index), definition: catalogOverrides(definition) })),
    chair: catalogOverrides(saved.data?.chair ?? customMember),
  }) : (!presets.isSuccess ? null : {
    members: preset.members.slice(0, Math.min(preset.count, COUNCIL_BOARD_MAX_MEMBERS)).map((definition, index) => ({ id: String(index), definition: catalogOverrides(definition) })),
    chair: modelMember(preset.chair),
  });
  const board: Board | null = current?.edited ?? (current === null ? null : defaults);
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
    available, sessionRoster, defaults: sessionRoster ? saved : presets, board, ready,
    setup: current === null ? null : { id: current.id, roster },
    reset: () => setDraft(null),
    open: () => {
      if (current !== null) return false;
      setDraft({ id: newId(), sessionId, sessionRoster, edited: null });
      return true;
    },
    add: () => {
      const member = { id: newId(), definition: sessionRoster ? customMember : modelMember(model) };
      update((value) => value.members.length === COUNCIL_BOARD_MAX_MEMBERS ? value : { ...value, members: [...value.members, member] });
    },
    remove: (id: string) => update((value) => ({ ...value, members: value.members.filter((member) => member.id !== id) })),
    edit: (id: string, definition: Member) => update((value) => ({ ...value, members: value.members.map((member) => member.id === id ? { id, definition } : member) })),
    editChair: (chair: Member) => update((value) => ({ ...value, chair })),
    loadPreset: (preset: CouncilRoster) => {
      const restore = (member: Member): Member => {
        if (!sessionRoster) return catalogOverrides(member);
        const { tools: _tools, ...definition } = member;
        return catalogOverrides({ ...definition, harness: definition.harness ?? HARNESS_NAME });
      };
      const edited = { members: preset.members.map((member) => ({ id: newId(), definition: restore(member) })), chair: restore(preset.chair) };
      setDraft((latest) => latest === null || latest.id !== current?.id ? latest : { ...latest, edited });
    },
  };
}

export function CouncilComposerControls({ council, disabled, onSave }: { readonly council: ReturnType<typeof useCouncilComposer>; readonly disabled: boolean; readonly onSave?: () => void }) {
  const { board, defaults, sessionRoster } = council;
  return (
    <section aria-label="Council configuration" className="min-w-0 p-3">
      <div className="flex items-center justify-between gap-2 pb-2">
        <h2 className="text-sm font-medium">Council</h2>
        <div className="flex items-center gap-2">
          <CouncilBoardPresets roster={council.ready ? council.setup?.roster ?? null : null} disabled={disabled} onLoad={council.loadPreset} />
          {onSave === undefined ? null : <Button type="button" variant="outline" size="sm" disabled={disabled || !council.ready} onClick={onSave}>Save roster</Button>}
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
                sessionRoster={sessionRoster}
              />
            ))}
            {board.members.length < COUNCIL_BOARD_MAX_MEMBERS ? (
              <Button type="button" variant="outline" className="h-auto min-h-24 w-36 shrink-0 self-stretch justify-center border-dashed" disabled={disabled} onClick={council.add}><PlusIcon aria-hidden /> Add member</Button>
            ) : null}
          </FadeScroll>
          <div data-slot="council-chair">
            <AgentCard title="Chair" member={board.chair} onChange={council.editChair} disabled={disabled} sessionRoster={sessionRoster} />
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
  readonly sessionRoster: boolean;
};

function AgentHarness({ value, onChange, disabled }: { value: AgentHarnessId; onChange: (value: AgentHarnessId) => void; disabled: boolean }) {
  const status = useHarnessStatus();
  const choices = harnessChoices(status.data?.harnesses ?? [], value === HARNESS_NAME ? null : value);
  const current = choices.find((choice) => (choice.value || HARNESS_NAME) === value);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button type="button" className="w-full min-w-0 justify-between" variant="outline" aria-label="Harness" disabled={disabled} />}>
        <TerminalIcon aria-hidden className="text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-left">{current?.label ?? value}</span><ChevronDownIcon aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuRadioGroup value={value} onValueChange={(next) => {
          const harness = next === HARNESS_NAME ? HARNESS_NAME : HARNESS_IDS.find((id) => id === next);
          if (harness !== undefined) onChange(harness);
        }}>
          {choices.map((choice) => <DropdownMenuRadioItem key={choice.value} value={choice.value || HARNESS_NAME} disabled={choice.disabled}>{choice.label}</DropdownMenuRadioItem>)}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function AgentCard({ title, member, onChange, onRemove, disabled, sessionRoster }: AgentCardProps) {
  const horizontal = onRemove === undefined;
  const agentId = member.kind === MemberKind.Agent ? member.agentId : null;
  const selected = agentId ?? CUSTOM_AGENT.id;
  const harness = member.harness ?? HARNESS_NAME;
  const native = harness !== HARNESS_NAME;
  const harnessStatus = useHarnessStatus(native);
  const nativeModels = useHarnessModels(native);
  const entries = native ? harnessEntries(harnessModelRows(
    (nativeModels.data?.harnesses ?? []).filter((row) => row.harnessId === harness), harnessStatus.data?.harnesses ?? [],
  )) : undefined;
  const chooseAgent = (next: string) => {
    if (next === selected) return;
    const { role } = member;
    onChange(next === CUSTOM_AGENT.id
      ? { kind: MemberKind.Model, model: "", role, harness }
      : { kind: MemberKind.Agent, agentId: next, role, harness });
  };
  const chooseHarness = (next: AgentHarnessId) => {
    if (next === harness) return;
    onChange(member.kind === MemberKind.Agent ? { ...member, harness: next, model: undefined }
      : { ...member, harness: next, model: "" });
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
        <AgentHarness value={harness} disabled={disabled} onChange={chooseHarness} />
        <ModelPicker ariaLabel="Model" variant="popover" entries={entries}
          emptyLabel={agentId !== null ? "Agent default" : native ? "Harness default" : sessionRoster ? "Default model" : "Chat model"}
          value={member.model ?? ""} disabled={disabled}
          onChange={(model) => onChange(member.kind === MemberKind.Agent ? { ...member, model: model || undefined } : { ...member, model })}
        />
        {agentId === null ? <>
          <CouncilPromptPicker title={title} prompt={member.systemPrompt} disabled={disabled} onChange={(systemPrompt) => onChange({ ...member, systemPrompt })} />
          <EntityPicker kind="skills" variant="popover" multiple ariaLabel="Skills" placeholder="Skills" leading={<SkillIcon aria-hidden className="text-muted-foreground" />} value={member.skills ?? []} disabled={disabled} onChange={(skills) => { if (skills.length <= SKILL_LIMIT) onChange({ ...member, skills }); }} />
        </> : null}
      </div>
    </fieldset>
  );
}
