import { useQuery } from "@tanstack/react-query";
import { ScrollTextIcon } from "lucide-react";
import { useCallback, useState } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { SettingsGroup, SettingsRow } from "./Group";
import { useIsOperator } from "./SettingsSidebar";
import { SystemPromptDialog } from "./SystemPromptDialog";
import { SYSTEM_PROMPT_SOURCE_LABEL, SystemPromptSource, sourcesOf } from "./SystemPromptModel";
import type { SystemPromptState } from "./SystemPromptModel";

const HINT = "Applies to every session, from the next message.";

function SourceBadges({ state }: { state: SystemPromptState }) {
  return (
    <span className="flex flex-wrap gap-1">
      {sourcesOf(state).map((source) => (
        <Badge key={source} variant={source === SystemPromptSource.Builtin ? "outline" : "secondary"} className="w-fit" data-slot="system-prompt-source">
          {SYSTEM_PROMPT_SOURCE_LABEL[source]}
        </Badge>
      ))}
    </span>
  );
}

/** Settings, Sessions, General, Prompts: the system prompt the model gets. A host-wide file, saved by the dialog's own Save (not by Save settings). */
export function SystemPromptSettings() {
  const client = useClient();
  const operator = useIsOperator();
  const found = useQuery({ queryKey: keys.systemPrompt, queryFn: () => client.systemPrompt.get({}), enabled: operator, retry: false });
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  if (!operator) return null;
  const state = found.data;
  return (
    <div className="flex flex-col gap-2" data-slot="system-prompt">
      {found.isError ? <ProblemAlert message={messageOf(found.error)} /> : null}
      {found.isPending ? <Spinner className="size-4" /> : null}
      {state === undefined ? null : (
        <SettingsGroup label="System prompt">
          <SettingsRow label="System prompt" description={HINT} source={<SourceBadges state={state} />}>
            <Button type="button" size="sm" variant="outline" aria-label="View or edit the system prompt" title={state.writable ? "View or edit the system prompt" : "View the system prompt. This host keeps no folder for it, so it cannot be edited"} onClick={() => setOpen(true)}>
              <ScrollTextIcon aria-hidden="true" data-icon="inline-start" />
              {state.writable ? "Edit" : "View"}
            </Button>
          </SettingsRow>
        </SettingsGroup>
      )}
      {open && state !== undefined ? <SystemPromptDialog state={state} onClose={close} /> : null}
    </div>
  );
}
