import { useReducer, useRef } from "react";
import { ChevronDownIcon, PlusIcon, SettingsIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { reduceSplitAction, SPLIT_ACTION_IDLE, SplitActionEvent, SplitActionPhase } from "@/components/ui/lib/split-action";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { AttachmentsControl } from "../../features/attachments/AttachmentsControl";
import { GLOBAL_WORKSPACE } from "../../features/navigation/Routes";
import { NewSessionKind, newSessionPlan } from "../../features/navigation/NewSession";
import { useResolvedWorkspace, useWorkspaceNavigation } from "../../features/navigation/WorkspaceNavigation";
import { Tip } from "../../features/sidebar/Tip";
import { Link } from "../../router/Router";
import { UiSlot } from "../../slots/Slots";
import type { SlotRegistry } from "../../slots/Slots";
import { AgentSessionMenuItems, useOpenSession } from "../sessions/AgentSessionMenu";
import { SESSIONS_ROUTE } from "../sessions/paths";


export type HeaderApi = {
  readonly attachmentsOpen: boolean;
  readonly setAttachmentsOpen: (open: boolean) => void;
  readonly openSettings: () => void;
};

/** `fill` spans the row and always shows the label, for the sidebar. */
export function NewSessionButton({ fill = false }: { readonly fill?: boolean }) {
  const openSession = useOpenSession();
  const restoreTriggerFocus = useRef(true);
  const [split, dispatchSplit] = useReducer(reduceSplitAction, SPLIT_ACTION_IDLE);
  const workspace = useResolvedWorkspace();
  const navigation = useWorkspaceNavigation();
  const plan = newSessionPlan(workspace?.scope ?? GLOBAL_WORKSPACE, navigation?.state.target ?? null);
  const path = plan.kind === NewSessionKind.Orchestrator ? plan.path : SESSIONS_ROUTE;
  return (
    <div role="group" aria-label="New session" data-split-state={split.phase} className={`inline-flex shrink-0 items-center rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 has-focus-visible:bg-primary/90 data-[split-state=open]:bg-primary/90 ${fill ? "w-full" : ""}`}>
      <Tip label="New session" side="bottom">
        <Button size="sm" className={`h-(--chrome-control-height) rounded-r-none bg-transparent focus-visible:bg-primary/80 ${fill ? "min-w-0 flex-1" : ""}`} aria-label="New session" data-new-session={plan.kind} nativeButton={false} render={<Link to={path} />}>
          <PlusIcon data-icon="inline-start" />
          <span className={fill ? "truncate" : "hidden @xl/chat:inline"}>New session</span>
        </Button>
      </Tip>
      <DropdownMenu open={split.phase === SplitActionPhase.MenuOpen} onOpenChange={(open) => {
        dispatchSplit({ type: open ? SplitActionEvent.Opened : SplitActionEvent.Closed });
        if (open) restoreTriggerFocus.current = true;
      }}>
        <Tip label="Choose agent for new session" side="bottom">
          <DropdownMenuTrigger render={<Button size="icon-sm" className="size-(--chrome-control-height) rounded-l-none bg-transparent focus-visible:bg-primary/80 aria-expanded:bg-primary/80" aria-label="Choose agent for new session" />}>
            <ChevronDownIcon />
          </DropdownMenuTrigger>
        </Tip>
        <DropdownMenuContent align="end" className="w-64" aria-label="Choose agent for new session" finalFocus={() => restoreTriggerFocus.current}>
          { }
          <AgentSessionMenuItems scope={workspace?.scope ?? GLOBAL_WORKSPACE} onOpenCouncil={() => { restoreTriggerFocus.current = false; }} onChoose={(agent) => {
            restoreTriggerFocus.current = false;
            void openSession(agent);
          }} />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

export function registerHeaderActions(registry: SlotRegistry): () => void {
  const removers = [
    registry.register({
      slot: UiSlot.ChatHeaderActions,
      id: "app/header-attachments",
      order: -30,
      render: (ctx) =>
        ctx.header === undefined ? null : <AttachmentsControl key={ctx.sessionId} sessionId={ctx.sessionId} open={ctx.header.attachmentsOpen} onOpenChange={ctx.header.setAttachmentsOpen} />,
    }),
    registry.register({
      slot: UiSlot.ChatHeaderActions,
      id: "app/header-settings",
      order: -20,
      render: (ctx) =>
        ctx.header === undefined ? null : (
          <Tip label="Session settings" side="bottom">
            <Button variant="outline" size="icon-sm" aria-label="Session settings" aria-haspopup="dialog" onClick={ctx.header.openSettings}>
              <SettingsIcon />
            </Button>
          </Tip>
        ),
    }),
    registry.register({
      slot: UiSlot.ChatHeaderActions,
      id: "app/header-new-session",
      order: 1000,
      render: () => <NewSessionButton />,
    }),
  ];
  return () => removers.forEach((remove) => remove());
}
