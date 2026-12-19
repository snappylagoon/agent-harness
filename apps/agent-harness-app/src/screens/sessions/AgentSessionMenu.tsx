import { DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel } from "@/components/ui/dropdown-menu";
import { disabledReason } from "../../features/chat/AgentPicker";
import { useAgentList } from "../../features/pickers/Hooks";
import { notifyError } from "../../lib/Toast";
import { navigate, pathFor } from "../../router/Router";
import { SESSION_ROUTE } from "./paths";
import { useCreateSession } from "./useCreateSession";

/** Both new-chat controls use the same creation path and catalogue availability rules. */
export function useOpenSession() {
  const create = useCreateSession();
  return async (agent: string | null): Promise<void> => {
    try {
      const created = await create(agent === null ? {} : { catalogAgent: agent });
      navigate(pathFor(SESSION_ROUTE, { id: created.session.id }));
    } catch (error) {
      notifyError(error);
    }
  };
}

export function AgentSessionMenuItems({ onChoose }: { readonly onChoose: (agent: string) => void }) {
  const agents = useAgentList();
  if ((agents.data ?? []).length === 0) {
    return (
      <DropdownMenuGroup>
        <DropdownMenuLabel className="font-normal">No agents</DropdownMenuLabel>
      </DropdownMenuGroup>
    );
  }
  return (agents.data ?? []).map((agent) => {
    const reason = disabledReason(agent);
    return (
      <DropdownMenuItem key={agent.id} disabled={reason !== null} title={reason ?? undefined} onClick={() => onChoose(agent.id)}>
        {agent.name}
      </DropdownMenuItem>
    );
  });
}
