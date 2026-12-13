import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { HandIcon, FilePenLineIcon, ShieldAlertIcon, ShieldCheckIcon } from "lucide-react";
import { useState } from "react";
import type { ComponentType } from "react";

import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { InputGroupButton } from "@/components/ui/input-group";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { notifyError } from "../../lib/Toast";
import { Tip } from "../sidebar/Tip";
import { PERMISSION_ABOUT, PERMISSION_LABEL, PERMISSION_ORDER, PermissionChoice, choiceOfConfig, configOf, loadPermissionChoice, savePermissionChoice } from "./PermissionMode";

// The permission selector of the composer footer: one choice for how every approval of the session is answered (a tool, a file, an MCP server): Ask for approval,
// Accept edits, Approve for me, Full access (`PermissionMode.ts`). It is the session's own `agent.permissions`, written with `sessions.settings.update` (a
// choice wider than the session's type is an operator's to make: the engine's answer is shown), and the last choice is kept by the app so the next session
// starts with it. On the new-session landing there is no session yet: the choice is only kept, and `useCreateSession` writes it into the session it makes.

const ICON: Readonly<Record<PermissionChoice, ComponentType<{ className?: string }>>> = {
  ask: HandIcon,
  accept_edits: FilePenLineIcon,
  approve_for_me: ShieldCheckIcon,
  full_access: ShieldAlertIcon,
};

/** Full access reads as a warning wherever it shows. */
const WARN = "text-amber-600 dark:text-amber-400";

export function PermissionSelector({ sessionId }: { sessionId: string | null }) {
  const client = useClient();
  const queries = useQueryClient();
  // a radio item does not close its menu by itself: a choice does
  const [open, setOpen] = useState(false);
  const [remembered, setRemembered] = useState<PermissionChoice>(loadPermissionChoice);
  const settings = useQuery({
    queryKey: keys.sessions.settings(sessionId ?? ""),
    enabled: sessionId !== null,
    // the whole answer, as the session settings dialog caches it under this key: the two share one entry
    queryFn: () => client.sessions.settings.get({ sessionId: sessionId as string }),
    retry: false,
  });
  const choose = useMutation({
    mutationFn: async (choice: PermissionChoice) => {
      if (sessionId !== null) {
        await client.sessions.settings.update({ sessionId, config: configOf(choice) as never });
      }
      return choice;
    },
    onSuccess: async (choice) => {
      savePermissionChoice(choice);
      setRemembered(choice);
      if (sessionId !== null) {
        await queries.invalidateQueries({ queryKey: keys.sessions.settings(sessionId) });
      }
    },
    onError: (error) => void notifyError(error),
  });
  // the session's own settings once they are read; the remembered choice before that and on the landing
  const stored: PermissionChoice = sessionId !== null && settings.data !== undefined ? choiceOfConfig(settings.data.settings.effective) : remembered;
  const shown = choose.isPending ? choose.variables : stored;
  const Icon = ICON[shown];
  const warn = shown === PermissionChoice.FullAccess;
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <Tip label={`${PERMISSION_LABEL[shown]}: ${PERMISSION_ABOUT[shown]}`}>
        <DropdownMenuTrigger render={<InputGroupButton type="button" size="xs" aria-label={`Permissions: ${PERMISSION_LABEL[shown]}`} data-slot="permission-selector" data-choice={shown} className={warn ? WARN : undefined} />}>
          <Icon aria-hidden="true" />
        </DropdownMenuTrigger>
      </Tip>
      <DropdownMenuContent side="top" align="start" className="w-56">
        <DropdownMenuRadioGroup value={shown} onValueChange={(next) => {
            setOpen(false);
            choose.mutate(next as PermissionChoice);
          }} aria-label="Permissions">
          {PERMISSION_ORDER.map((choice) => {
            const ItemIcon = ICON[choice];
            return (
              <DropdownMenuRadioItem key={choice} value={choice} title={PERMISSION_ABOUT[choice]}>
                <ItemIcon aria-hidden="true" />
                {PERMISSION_LABEL[choice]}
              </DropdownMenuRadioItem>
            );
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
