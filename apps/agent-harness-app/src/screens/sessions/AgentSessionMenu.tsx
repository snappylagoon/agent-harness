import { UsersIcon } from "lucide-react";
import { COUNCIL_SESSION_TYPE } from "../../features/council/CouncilBindings";
import { DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel } from "@/components/ui/dropdown-menu";
import { disabledReason } from "../../features/chat/AgentPicker";
import { initialNewSessionDraft } from "../../features/chat/NewSessionModelPrefs";
import { useCouncilAvailable } from "../../features/council/useCouncil";
import type { LayoutScope } from "../../features/layout/Layout";
import { newSessionPath } from "../../features/navigation/Routes";
import { useAgentList } from "../../features/pickers/Hooks";
import { notifyError } from "../../lib/Toast";
import { navigate, pathFor } from "../../router/Router";
import { SESSION_ROUTE } from "./paths";
import { useCreateSession } from "./useCreateSession";

export function useOpenSession() {
  const create = useCreateSession();
  return async (agent: string | null): Promise<void> => {
    try {
      const draft = initialNewSessionDraft();
      const created = await create(agent === null ? { ...draft.choice, harness: draft.harness } : { catalogAgent: agent });
      navigate(pathFor(SESSION_ROUTE, { id: created.session.id }));
    } catch (error) {
      notifyError(error);
    }
  };
}

export function AgentSessionMenuItems({ scope, onChoose, onOpenCouncil }: {
  readonly scope: LayoutScope;
  readonly onChoose: (agent: string) => void;
  readonly onOpenCouncil?: () => void;
}) {
  const agents = useAgentList();
  const councilAvailable = useCouncilAvailable();
  const items = agents.data ?? [];
  return <>
    {councilAvailable ? <DropdownMenuItem onClick={() => {
      onOpenCouncil?.();
      navigate(newSessionPath(scope, COUNCIL_SESSION_TYPE));
    }}><UsersIcon aria-hidden /> Council</DropdownMenuItem> : null}
    {items.length === 0 ? <DropdownMenuGroup><DropdownMenuLabel className="font-normal">No agents</DropdownMenuLabel></DropdownMenuGroup>
      : items.map((agent) => {
        const reason = disabledReason(agent);
        return <DropdownMenuItem key={agent.id} disabled={reason !== null} title={reason ?? undefined} onClick={() => onChoose(agent.id)}>
          {agent.name}
        </DropdownMenuItem>;
      })}
  </>;
}
