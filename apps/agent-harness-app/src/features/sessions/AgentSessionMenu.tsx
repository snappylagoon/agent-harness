import { UsersIcon } from "lucide-react";
import { COUNCIL_SESSION_TYPE } from "../council/CouncilBindings";
import { DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel } from "@/components/ui/dropdown-menu";
import { disabledReason } from "../chat/AgentPicker";
import { initialNewSessionDraft } from "../chat/NewSessionModelPrefs";
import { useCouncilAvailable } from "../council/useCouncil";
import type { LayoutScope } from "../layout/Layout";
import { newSessionPath } from "../navigation/Routes";
import { useAgentList } from "../pickers/Hooks";
import { notifyError } from "../../lib/Toast";
import { navigate, pathFor } from "../../router/Router";
import { SESSION_ROUTE } from "../../screens/sessions/paths";
import { useCreateSession } from "../../screens/sessions/useCreateSession";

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
