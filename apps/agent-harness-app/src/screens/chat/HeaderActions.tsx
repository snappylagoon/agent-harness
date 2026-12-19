import { useRef } from "react";
import { ChevronDownIcon, PlusIcon, SettingsIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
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

// The chat header's own buttons as built-ins of `chat.header.actions` (owner `app`): Attachments, Session settings and New session. A plugin's
// button sorts with them by `order` (the built-ins sit at -30, -20 and 1000). The sidebar toggle and the session picker are not actions: they stay in the header.

/** What the header hands its built-in buttons: the state they act on. */
export type HeaderApi = {
  readonly attachmentsOpen: boolean;
  readonly setAttachmentsOpen: (open: boolean) => void;
  readonly openSettings: () => void;
};

/** In a project, the button starts another Orchestrator session in that project (the rail's New session button does the same); elsewhere it opens the sessions page. */
function NewSessionButton() {
  const openSession = useOpenSession();
  const restoreTriggerFocus = useRef(true);
  const workspace = useResolvedWorkspace();
  const navigation = useWorkspaceNavigation();
  const plan = newSessionPlan(workspace?.scope ?? GLOBAL_WORKSPACE, navigation?.state.target ?? null);
  const path = plan.kind === NewSessionKind.Orchestrator ? plan.path : SESSIONS_ROUTE;
  return (
    <div role="group" aria-label="New session" className="inline-flex shrink-0 items-center rounded-lg hover:bg-muted/50 has-focus-visible:bg-muted/50">
      <Tip label="New session" side="bottom">
        <Button variant="ghost" size="sm" className="h-(--chrome-control-height) rounded-r-none" aria-label="New session" data-new-session={plan.kind} nativeButton={false} render={<Link to={path} />}>
          <PlusIcon data-icon="inline-start" />
          <span className="hidden @xl/chat:inline">New session</span>
        </Button>
      </Tip>
      <DropdownMenu onOpenChange={(open) => {
        if (open) restoreTriggerFocus.current = true;
      }}>
        <Tip label="Choose agent for new session" side="bottom">
          <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" className="size-(--chrome-control-height) rounded-l-none" aria-label="Choose agent for new session" />}>
            <ChevronDownIcon />
          </DropdownMenuTrigger>
        </Tip>
        <DropdownMenuContent align="end" className="w-64" aria-label="Choose agent for new session" finalFocus={() => restoreTriggerFocus.current}>
          {/* A selection navigates to another pane; restoring this trigger would refocus the old chat. Escape still restores it. */}
          <AgentSessionMenuItems onChoose={(agent) => {
            restoreTriggerFocus.current = false;
            void openSession(agent);
          }} />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** Put the header's built-in buttons into `registry`. Returns the remover of all of them. */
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
