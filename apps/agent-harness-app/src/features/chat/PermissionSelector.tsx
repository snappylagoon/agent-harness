import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";

import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { DefaultMark } from "@/components/ui/default-mark";
import { InputGroupButton } from "@/components/ui/input-group";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { notifyError } from "../../lib/Toast";
import { Tip, TooltipGroup } from "../sidebar/Tip";
import { PERMISSION_MODE_PATH, setIn } from "../settings/TypeSettings";
import type { Dict } from "../settings/TypeSettings";
import { useSessionTypeList } from "../pickers/Hooks";
import { setPendingPermission, usePendingPermission } from "./PendingPermission";
import { DEFAULT_PERMISSION, PERMISSION_MODES, PermissionChoice, choiceOfConfig, configOf, permissionModeOf, permissionsOf } from "./PermissionMode";


const WARN = "text-amber-600 dark:text-amber-400";

export function PermissionSelector({ sessionId }: { sessionId: string | null }) {
  const client = useClient();
  const describedBy = useId();
  const queries = useQueryClient();
  const [open, setOpen] = useState(false);
  const pending = usePendingPermission();
  const types = useSessionTypeList();
  const firstType = types.data?.[0]?.code ?? null;
  const typeSettings = useQuery({
    queryKey: keys.config.typeSettings(firstType ?? ""),
    enabled: sessionId === null && firstType !== null,
    queryFn: async () => (await client.sessionTypes.settings.get({ code: firstType! })).settings,
    retry: false,
  });
  const settings = useQuery({
    queryKey: keys.sessions.settings(sessionId ?? ""),
    enabled: sessionId !== null,
    queryFn: () => client.sessions.settings.get({ sessionId: sessionId as string }),
    retry: false,
  });
  const typeCode = sessionId === null ? firstType : (settings.data?.settings.sessionType ?? firstType);
  const saveAsTypeDefault = async (choice: PermissionChoice): Promise<void> => {
    if (typeCode === null) return;
    try {
      const stored = (await client.sessionTypes.settings.get({ code: typeCode })).settings;
      const config = setIn((stored?.config ?? {}) as Dict, PERMISSION_MODE_PATH, permissionsOf(choice).mode);
      await client.sessionTypes.settings.update({ code: typeCode, config, replace: true, ...(stored?.runtime ? {} : { runtime: { graph: typeCode } }), expectedVersion: stored?.version ?? 0 } as never);
    } catch {
      return;
    } finally {
      await queries.invalidateQueries({ queryKey: keys.config.all });
    }
  };
  const choose = useMutation({
    mutationFn: async (choice: PermissionChoice) => {
      if (sessionId === null) {
        setPendingPermission(choice);
      } else {
        await client.sessions.settings.update({ sessionId, config: configOf(choice) as never });
      }
      await saveAsTypeDefault(choice);
      return choice;
    },
    onSuccess: async (choice) => {
      if (sessionId !== null) {
        await queries.invalidateQueries({ queryKey: keys.sessions.settings(sessionId) });
      }
    },
    onError: (error) => void notifyError(error),
  });
  const typeDefault: PermissionChoice = typeSettings.data === undefined ? DEFAULT_PERMISSION : choiceOfConfig(typeSettings.data.config);
  const stored: PermissionChoice = sessionId !== null ? (settings.data === undefined ? DEFAULT_PERMISSION : choiceOfConfig(settings.data.settings.effective)) : (pending ?? typeDefault);
  const shown = choose.isPending ? choose.variables : stored;
  const current = permissionModeOf(shown);
  const Icon = current.icon;
  const warn = shown === PermissionChoice.FullAccess;
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <Tip label={shown === DEFAULT_PERMISSION ? `${current.label} (default)` : current.label}>
        <DropdownMenuTrigger render={<InputGroupButton type="button" size="xs" aria-label={`Permissions: ${current.label}`} data-slot="permission-selector" data-choice={shown} className={warn ? WARN : undefined} />}>
          <Icon aria-hidden="true" />
        </DropdownMenuTrigger>
      </Tip>
      <DropdownMenuContent side="top" align="start" className="w-56">
        <DropdownMenuRadioGroup value={shown} onValueChange={(next) => {
            setOpen(false);
            choose.mutate(next as PermissionChoice);
          }} aria-label="Permissions">
          <TooltipGroup>
          {PERMISSION_MODES.map((mode) => (
            <Tip key={mode.id} label={mode.tooltip} side="right">
              <DropdownMenuRadioItem value={mode.id} aria-describedby={`${describedBy}-${mode.id}`}>
                <mode.icon aria-hidden="true" />
                {mode.label}
                {mode.id === DEFAULT_PERMISSION ? <DefaultMark variant="text" /> : null}
              </DropdownMenuRadioItem>
            </Tip>
          ))}
          </TooltipGroup>
        </DropdownMenuRadioGroup>
        {PERMISSION_MODES.map((mode) => (
          <span key={mode.id} id={`${describedBy}-${mode.id}`} hidden>
            {mode.tooltip}
          </span>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
