import { GripVerticalIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { COUNCIL_BOARD_MAX_MEMBERS, COUNCIL_SKILL_LIMIT, MemberKind, type Member } from "@agent-harness/plugin-council/Ui";
import { Button } from "@/components/ui/button";
import { EntityPicker } from "@/components/ui/entity-picker";
import { FadeScroll } from "@/components/ui/fade-scroll";
import { Input } from "@/components/ui/input";
import { CARD_FRAME, COLUMN_BACKGROUND } from "../board/BoardParts";
import { edgeSpeed } from "../board/BoardDrag";
import { AgentAvatar } from "../chat/AgentAvatar";
import { SkillIcon } from "../kinds/KindIcons";
import { PersonalityPicker } from "../personalities/PersonalityPicker";
import { CouncilModelPicker } from "./CouncilModelPicker";
import { CouncilPromptPicker } from "./CouncilPromptPicker";

export type BoardMember = { readonly id: string; readonly definition: Member };
type DragPreview = { readonly card: HTMLElement; readonly width: number; readonly offsetX: number; readonly offsetY: number };
type MemberDrag = { readonly id: string; readonly pointerId: number; readonly target: string | null; readonly preview: DragPreview };
type DropSide = "before" | "after";

const CUSTOM_AGENT = { id: ":custom", label: "Custom", searchText: "Custom" };

function targetAt(board: HTMLElement, x: number, y: number): string | null {
  const card = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-council-member]");
  return card && board.contains(card) ? card.dataset.councilMember ?? null : null;
}

function positionPreview(node: HTMLElement, preview: DragPreview, point: { x: number; y: number }): void {
  node.style.transform = `translate3d(${point.x - preview.offsetX}px, ${point.y - preview.offsetY}px, 0)`;
}

export function CouncilMemberBoard({ members, disabled, sessionRoster, chatModel, onAdd, onRemove, onChange, onMove }: {
  readonly members: readonly BoardMember[];
  readonly disabled: boolean;
  readonly sessionRoster: boolean;
  readonly chatModel: string;
  readonly onAdd: () => void;
  readonly onRemove: (id: string) => void;
  readonly onChange: (id: string, member: Member) => void;
  readonly onMove?: (id: string, target: string) => void;
}) {
  const editingDefaults = onMove !== undefined;
  const [drag, setDrag] = useState<MemberDrag | null>(null);
  const board = useRef<HTMLDivElement>(null);
  const point = useRef({ x: 0, y: 0 });
  const ghost = useRef<HTMLDivElement | null>(null);
  const helpId = useId();
  const dragging = drag !== null && !disabled;
  const from = members.findIndex((member) => member.id === drag?.id);
  const to = members.findIndex((member) => member.id === drag?.target);
  const dropSide: DropSide | undefined = dragging && from >= 0 && to >= 0 && from !== to ? (from < to ? "after" : "before") : undefined;
  useEffect(() => {
    if (!dragging) return;
    let frame = requestAnimationFrame(scroll);
    function scroll() {
      frame = requestAnimationFrame(scroll);
      const strip = board.current;
      if (strip === null) return;
      const { x, y } = point.current;
      const bounds = strip.getBoundingClientRect();
      if (x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom) return;
      const before = strip.scrollLeft;
      strip.scrollLeft += edgeSpeed(x, bounds.left, bounds.right);
      if (strip.scrollLeft === before) return;
      const target = targetAt(strip, x, y);
      setDrag((current) => current === null || current.target === target ? current : { ...current, target });
    }
    return () => cancelAnimationFrame(frame);
  }, [dragging]);
  return <>
    {editingDefaults ? <p id={helpId} className="sr-only">Drag to reorder. Use Left, Right, Home, or End to move a member. Escape cancels a drag.</p> : null}
    <FadeScroll ref={board} axis="x" className="-mx-1.5 flex min-w-0 items-stretch gap-2 overflow-x-auto px-1.5 pb-2" role="region" aria-label="Council members" tabIndex={0} data-slot="council-board"
      onPointerMove={(event) => {
        if (disabled || drag?.pointerId !== event.pointerId) return;
        point.current = { x: event.clientX, y: event.clientY };
        if (ghost.current !== null) positionPreview(ghost.current, drag.preview, point.current);
        const target = targetAt(event.currentTarget, event.clientX, event.clientY);
        if (drag.target !== target) setDrag({ ...drag, target });
      }}
      onPointerUp={(event) => {
        if (drag?.pointerId !== event.pointerId) return;
        setDrag(null);
        const target = targetAt(event.currentTarget, event.clientX, event.clientY);
        if (!disabled && target !== null) onMove?.(drag.id, target);
      }}
      onPointerCancel={(event) => { if (drag?.pointerId === event.pointerId) setDrag(null); }}
      onLostPointerCapture={(event) => { if (drag?.pointerId === event.pointerId) setDrag(null); }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && drag !== null) {
          event.preventDefault();
          event.stopPropagation();
          setDrag(null);
        }
      }}>
      {members.map(({ id, definition }, index) => {
        const title = definition.role ?? `Member ${index + 1}`;
        return (
          <AgentCard
            key={id}
            title={title}
            member={definition}
            memberId={id}
            lifted={dragging && drag.id === id}
            dropSide={index === to ? dropSide : undefined}
            handle={editingDefaults ? (
              <Button type="button" variant="ghost" size="icon-sm" className="shrink-0 touch-none cursor-grab active:cursor-grabbing"
                aria-label={`Reorder ${title}`} aria-describedby={helpId} disabled={disabled || members.length < 2}
                onPointerDown={(event) => {
                  if (event.button !== 0 || drag !== null) return;
                  const source = event.currentTarget.closest<HTMLElement>("[data-council-member]");
                  if (source === null) return;
                  const bounds = source.getBoundingClientRect();
                  const card = source.cloneNode(true) as HTMLElement;
                  card.removeAttribute("id");
                  card.removeAttribute("data-council-member");
                  for (const element of card.querySelectorAll("[id]")) element.removeAttribute("id");
                  event.preventDefault();
                  event.currentTarget.focus();
                  event.currentTarget.setPointerCapture?.(event.pointerId);
                  point.current = { x: event.clientX, y: event.clientY };
                  setDrag({ id, pointerId: event.pointerId, target: id, preview: {
                    card, width: bounds.width, offsetX: event.clientX - bounds.left, offsetY: event.clientY - bounds.top,
                  } });
                }}
                onKeyDown={(event) => {
                  const to = event.key === "ArrowLeft" ? index - 1 : event.key === "ArrowRight" ? index + 1
                    : event.key === "Home" ? 0 : event.key === "End" ? members.length - 1 : null;
                  if (to === null || drag !== null) return;
                  event.preventDefault();
                  const target = members[to];
                  if (target !== undefined) onMove(id, target.id);
                }}>
                <GripVerticalIcon aria-hidden className="text-muted-foreground" />
              </Button>
            ) : null}
            onChange={(next) => onChange(id, next)}
            onRemove={() => onRemove(id)}
            removeDisabled={editingDefaults && members.length === 1}
            editableName={editingDefaults}
            disabled={disabled}
            sessionRoster={sessionRoster}
            chatModel={chatModel}
            defaultLabel={editingDefaults ? "Default model" : undefined}
          />
        );
      })}
      {members.length < COUNCIL_BOARD_MAX_MEMBERS ? (
        <Button type="button" variant="outline" className="h-auto min-h-24 w-36 shrink-0 self-stretch justify-center border-dashed" disabled={disabled} onClick={onAdd}><PlusIcon aria-hidden /> Add member</Button>
      ) : null}
    </FadeScroll>
    {!dragging ? null : createPortal(
      <div data-slot="council-drag-ghost" aria-hidden="true" inert
        className="pointer-events-none fixed top-0 left-0 z-[1000] rounded-lg bg-card opacity-75 shadow-xl ring-1 ring-foreground/10 will-change-transform"
        style={{ width: drag.preview.width }}
        ref={(node) => {
          ghost.current = node;
          if (node === null) return;
          if (!node.hasChildNodes()) node.append(drag.preview.card);
          positionPreview(node, drag.preview, point.current);
        }} />,
      document.body,
    )}
  </>;
}

export function CouncilChairCard(props: Omit<AgentCardProps, "title" | "onRemove">) {
  return <AgentCard title="Chair" {...props} />;
}

export function CouncilSkillsPicker({ value, disabled, onChange, label = "Skills" }: {
  readonly value: string[] | undefined;
  readonly disabled: boolean;
  readonly onChange: (skills: string[]) => void;
  readonly label?: string;
}) {
  return <EntityPicker kind="skills" variant="popover" multiple ariaLabel={label} placeholder="Skills"
    leading={<SkillIcon aria-hidden className="text-muted-foreground" />} value={value ?? []} disabled={disabled}
    onChange={(skills) => { if (skills.length <= COUNCIL_SKILL_LIMIT) onChange(skills); }} />;
}

type AgentCardProps = {
  readonly title: string;
  readonly member: Member;
  readonly onChange: (member: Member) => void;
  readonly onRemove?: () => void;
  readonly removeDisabled?: boolean;
  readonly memberId?: string;
  readonly lifted?: boolean;
  readonly dropSide?: DropSide;
  readonly handle?: ReactNode;
  readonly editableName?: boolean;
  readonly defaultLabel?: string;
  readonly disabled: boolean;
  readonly sessionRoster: boolean;
  readonly chatModel: string;
};

function AgentCard({ title, member, onChange, onRemove, removeDisabled, memberId, lifted, dropSide, handle, editableName, disabled, sessionRoster, chatModel, defaultLabel = sessionRoster ? "Default model" : "Chat model" }: AgentCardProps) {
  const horizontal = onRemove === undefined;
  const agentId = member.kind === MemberKind.Agent ? member.agentId : null;
  const selected = agentId ?? CUSTOM_AGENT.id;
  const harness = member.harness ?? HARNESS_NAME;
  const chooseAgent = (next: string) => {
    if (next === selected) return;
    const { role, personality, skills, systemPrompt } = member;
    onChange(next === CUSTOM_AGENT.id
      ? { kind: MemberKind.Model, model: "", role, harness, personality, skills, systemPrompt }
      : { kind: MemberKind.Agent, agentId: next, role, harness, personality, skills, systemPrompt });
  };
  return (
    <fieldset aria-label={title} data-council-member={memberId}
      className={`${CARD_FRAME} ${COLUMN_BACKGROUND} relative min-w-0 ${horizontal ? "" : "w-56 shrink-0"} ${lifted ? "opacity-40" : ""}`}>
      {dropSide === undefined ? null : <span aria-hidden="true" data-slot="council-drop-marker" data-side={dropSide}
        className={`pointer-events-none absolute inset-y-0 z-10 w-1 rounded-full bg-primary ${dropSide === "before" ? "-left-1 -ml-px -translate-x-1/2" : "-right-1 -mr-px translate-x-1/2"}`} />}
      <div className="flex min-h-7 min-w-0 items-center justify-between gap-1">
        {handle}
        {horizontal ? <h3 className="shrink-0 pr-2 font-medium">Chair</h3> : null}
        <div className={horizontal ? "w-56 min-w-0" : "min-w-0 flex-1"}>
          <EntityPicker kind="agents" ariaLabel="Choose agent" variant="popover" value={selected} disabled={disabled}
            extraItems={[CUSTOM_AGENT]}
            leading={<AgentAvatar agentRef={agentId ?? ""} />}
            {...(agentId === null && !horizontal ? { selectedLabel: title } : {})}
            onChange={chooseAgent}
          />
        </div>
        {onRemove === undefined ? null : <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${title}`} disabled={disabled || removeDisabled} onClick={onRemove}><Trash2Icon aria-hidden /></Button>}
      </div>
      <div className={`grid min-w-0 gap-2 ${horizontal ? "grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] items-start" : ""}`}>
        <CouncilModelPicker member={member} onChange={onChange} disabled={disabled}
          chatModel={chatModel} defaultLabel={defaultLabel} />
        <PersonalityPicker value={member.personality} inherit={agentId !== null} disabled={disabled} onChange={(personality) => onChange({ ...member, personality })} />
        <CouncilPromptPicker title={title} prompt={member.systemPrompt} disabled={disabled} inheritsAgent={agentId !== null}
          onChange={(systemPrompt) => onChange({ ...member, systemPrompt })} />
        <CouncilSkillsPicker value={member.skills} disabled={disabled} onChange={(skills) => onChange({ ...member, skills })} />
        {editableName ? <label className="block space-y-1">
          <span>Name</span>
          <Input aria-label={`Name for ${title}`} value={member.role ?? ""} maxLength={80} disabled={disabled}
            onChange={(event) => onChange({ ...member, role: event.target.value.trim() ? event.target.value : undefined })} />
        </label> : null}
      </div>
    </fieldset>
  );
}
