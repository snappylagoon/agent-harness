import { useQuery } from "@tanstack/react-query";
import { ScrollTextIcon } from "lucide-react";
import { useState } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { PillTabs } from "@/components/ui/pill-tabs";
import { Spinner } from "@/components/ui/spinner";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { SettingsGroup, SettingsRow } from "./Group";
import { useIsOperator } from "./SettingsSidebar";
import { SystemPromptEditor } from "./SystemPromptEditor";
import { SYSTEM_PROMPT_SOURCE_LABEL, SystemPromptKind, SystemPromptSource, sourcesOf } from "./SystemPromptModel";
import type { SystemPromptState } from "./SystemPromptModel";


const HINT = "Applies to every session, from the next message.";

const View = { InUse: "in_use", ...SystemPromptKind } as const;
type View = (typeof View)[keyof typeof View];

const TABS = [
  { value: View.InUse, label: "In use" },
  { value: View.Addition, label: "Add" },
  { value: View.Replacement, label: "Replace" },
] as const;

function InUse({ state }: { state: SystemPromptState }) {
  return (
    <>
      <DialogBody>
        <pre aria-label="System prompt in use" className="max-h-[55vh] overflow-auto rounded-md border bg-muted/30 p-3 font-mono text-xs whitespace-pre-wrap">{state.effective}</pre>
      </DialogBody>
      <DialogFooter showCloseButton />
    </>
  );
}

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

function SystemPromptDialog({ state }: { state: SystemPromptState }) {
  const [view, setView] = useState<View>(View.InUse);
  return (
    <>
      <div className="shrink-0 px-4 pb-3">
        <PillTabs label="System prompt text" value={view} onValueChange={setView} tabs={TABS} />
      </div>
      {view === View.InUse ? <InUse state={state} /> : <SystemPromptEditor key={view} kind={view} state={state} />}
    </>
  );
}

/** Settings, Sessions, General, Prompts: the system prompt the model gets. A host-wide file, saved at once (not by Save settings). */
export function SystemPromptSettings() {
  const client = useClient();
  const operator = useIsOperator();
  const found = useQuery({ queryKey: keys.systemPrompt, queryFn: () => client.systemPrompt.get({}), enabled: operator, retry: false });
  const [open, setOpen] = useState(false);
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
      <Dialog open={open && state !== undefined} onOpenChange={setOpen}>
        {state === undefined ? null : (
          <DialogContent scrollable className="sm:max-w-3xl" data-document-dialog="">
            <DialogHeader>
              <DialogTitle>System prompt</DialogTitle>
              <DialogDescription>{state.writable ? `Saved immediately. ${HINT}` : "This host keeps no folder for it: it is read only."}</DialogDescription>
            </DialogHeader>
            {state.writable ? <SystemPromptDialog state={state} /> : <InUse state={state} />}
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}
