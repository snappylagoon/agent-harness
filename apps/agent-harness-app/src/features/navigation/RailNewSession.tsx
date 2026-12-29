import { useLocalization } from "@agent-harness/i18n/react";
import { PlusIcon } from "lucide-react";
import { useReducer, useRef } from "react";

import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { reduceSplitAction, SPLIT_ACTION_IDLE, SplitActionEvent, SplitActionPhase } from "@/components/ui/lib/split-action";
import { Link, navigate } from "../../router/Router";
import { AgentSessionMenuItems, useOpenSession } from "../sessions/AgentSessionMenu";
import { focusComposer } from "../sidebar/FocusComposer";
import { NewSessionKind, newSessionLabelId } from "./NewSession";
import type { NewSessionPlan } from "./NewSession";
import type { WorkspaceScope } from "./Routes";

export function RailNewSession({ plan, scope, onNavigate }: { plan: NewSessionPlan; scope: WorkspaceScope; onNavigate: () => void }) {
  const { engine } = useLocalization();
  const openSession = useOpenSession();
  const restoreTriggerFocus = useRef(true);
  const [split, dispatch] = useReducer(reduceSplitAction, SPLIT_ACTION_IDLE);
  const label = engine.t(newSessionLabelId(plan.kind));
  return <DropdownMenu modal={false} open={split.phase === SplitActionPhase.MenuOpen} onOpenChange={(open) => {
    dispatch({ type: open ? SplitActionEvent.Opened : SplitActionEvent.Closed });
    if (open) restoreTriggerFocus.current = true;
  }}>
    <DropdownMenuTrigger openOnHover delay={150} closeDelay={150} nativeButton={false}
      aria-label={label} data-new-session={plan.kind}
      className="flex size-(--chrome-control-height) shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground outline-none hover:bg-primary/90 focus-visible:ring-3 focus-visible:ring-sidebar-ring/50 aria-expanded:bg-primary/90"
      onMouseDown={(event) => event.preventBaseUIHandler()}
      onClick={(event) => {
        event.preventBaseUIHandler();
        dispatch({ type: SplitActionEvent.Closed });
        restoreTriggerFocus.current = false;
        onNavigate();
        focusComposer();
      }} render={<Link to={plan.path} />}>
      <PlusIcon className="size-4" aria-hidden="true" />
    </DropdownMenuTrigger>
    <DropdownMenuContent side="right" align="start" className="w-64" aria-label={label} finalFocus={() => restoreTriggerFocus.current}>
      <DropdownMenuGroup>
        <DropdownMenuLabel>{engine.t(plan.kind === NewSessionKind.Chat ? "app.shell.chats" : "app.shell.projects")}</DropdownMenuLabel>
        {plan.kind === NewSessionKind.PickProject
          ? <DropdownMenuItem onClick={() => { restoreTriggerFocus.current = false; navigate(plan.path); onNavigate(); }}>{label}</DropdownMenuItem>
          : <AgentSessionMenuItems scope={scope} onOpenCouncil={() => { restoreTriggerFocus.current = false; onNavigate(); }} onChoose={(agent) => {
              restoreTriggerFocus.current = false;
              onNavigate();
              void openSession(agent);
            }} />}
      </DropdownMenuGroup>
    </DropdownMenuContent>
  </DropdownMenu>;
}
