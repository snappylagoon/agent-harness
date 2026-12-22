import { DEFAULT_PROJECT_AGENT } from "@agent-harness/client-sdk";
import { useEffect, useState } from "react";
import { XIcon } from "lucide-react";
import { newId } from "@agent-harness/core/BrowserInput";
import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { builtInPreset, COUNCIL_BOARD_MAX_MEMBERS, COUNCIL_CONTEXT_LIMIT, DEFAULT_PRESET, MemberKind, type MemberIsolation } from "@agent-harness/plugin-council/Ui";
import type { CouncilRoster, Member } from "@agent-harness/plugin-council/Ui";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";

import { useCouncilAvailable, useCouncilPresets, useCouncilRoster } from "./useCouncil";
import { CouncilBoardPresets } from "./CouncilBoardPresets";
import { CouncilChairCard, CouncilMemberBoard, CouncilRunOptions, type BoardMember } from "./CouncilMemberBoard";

type Board = Omit<CouncilRoster, "members"> & { readonly members: readonly BoardMember[] };
type CouncilSetup = { readonly id: string; readonly sessionId: string | null; readonly sessionRoster: boolean; readonly edited: Board | null };

const defaultCouncilAgent: Member = { kind: MemberKind.Agent, agentId: DEFAULT_PROJECT_AGENT, harness: HARNESS_NAME };
const readyMember = (member: Member): boolean => member.kind === MemberKind.Model || member.agentId.trim() !== "";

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
      ...defaultCouncilAgent, personality: preset.chairPersonality, skills: preset.chairSkills, systemPrompt: preset.chairSystemPrompt,
      ...(storedPreset === undefined ? {} : { model: preset.chair, reasoning: preset.chairReasoning }),
    },
    sharedInstructions: preset.sharedInstructions,
    synthesisInstructions: storedPreset?.instructions,
    minimumReplies: storedPreset?.minimumReplies,
    ...(storedPreset?.readOnly === undefined ? {} : { readOnly: storedPreset.readOnly }),
    ...(storedPreset?.isolation === undefined ? {} : { isolation: storedPreset.isolation }),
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
    ...(board.readOnly === undefined ? {} : { readOnly: board.readOnly }),
    ...(board.isolation === undefined ? {} : { isolation: board.isolation }),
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
    unsaved: current?.edited != null,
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
    editReadOnly: (readOnly: boolean) => update((value) => ({ ...value, readOnly })),
    editIsolation: (isolation: MemberIsolation) => update((value) => ({ ...value, isolation })),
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
          <CouncilRunOptions readOnly={board.readOnly} isolation={board.isolation} members={board.members.map(({ definition }) => definition)} disabled={disabled}
            onReadOnly={council.editReadOnly} onIsolation={council.editIsolation} />
          <CouncilMemberBoard members={board.members} disabled={disabled} sessionRoster={sessionRoster} chatModel={council.chatModel}
            onAdd={council.add} onRemove={council.remove} onChange={council.edit} />
          <div data-slot="council-chair">
            <CouncilChairCard member={board.chair} onChange={council.editChair} disabled={disabled} sessionRoster={sessionRoster} chatModel={council.chatModel} />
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
