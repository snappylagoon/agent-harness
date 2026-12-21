import { useState } from "react";
import { skipToken, useQuery } from "@tanstack/react-query";
import { ChevronDownIcon, FileTextIcon } from "lucide-react";
import { COUNCIL_CONTEXT_LIMIT } from "@agent-harness/plugin-council/Ui";

import { FadeText } from "@/components/ui/fade-text";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { EntityPicker } from "@/components/ui/entity-picker";
import { Textarea } from "@/components/ui/textarea";
import { useClient } from "../../client/ClientProvider";
import { useAgentDetail } from "../pickers/Hooks";

type Props = {
  readonly title: string;
  readonly prompt: string | undefined;
  readonly disabled: boolean;
  readonly inheritsAgent?: boolean;
  readonly label?: string;
  readonly onChange: (prompt: string | undefined) => void;
};

type PromptSource = { readonly kind: "prompt" | "agent"; readonly id: string };

function PromptEditor({ title, initial, inheritsAgent, onSave, onClose }: {
  readonly title: string;
  readonly initial: string;
  readonly inheritsAgent: boolean;
  readonly onSave: (prompt: string) => void;
  readonly onClose: () => void;
}) {
  const client = useClient();
  const [draft, setDraft] = useState(initial);
  const [source, setSource] = useState<PromptSource | null>(null);
  const promptId = source?.kind === "prompt" ? source.id : null;
  const agent = useAgentDetail(source?.kind === "agent" ? source.id : null);
  const prompt = useQuery({
    queryKey: ["council", "prompt-source", promptId],
    queryFn: promptId === null ? skipToken : async () => (await client.prompts.get({ id: promptId })).current.template,
    retry: false,
  });
  const text = source?.kind === "agent" ? agent.data?.definition["instructions"] : prompt.data;
  const pending = source?.kind === "agent" ? agent.isPending : prompt.isPending;
  const template = typeof text === "string" && text.trim() !== "" && text.length <= COUNCIL_CONTEXT_LIMIT ? text : null;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>System prompt · {title}</DialogTitle>
          <DialogDescription>
            Choose an existing prompt, copy an agent's instructions, or write your own.
            {inheritsAgent ? " The catalog agent keeps its saved instructions and also receives this prompt." : ""}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-2 sm:grid-cols-2">
          <EntityPicker kind="prompts" variant="popover" ariaLabel="Existing prompt" placeholder="Choose a prompt" value={source?.kind === "prompt" ? source.id : null} onChange={(id) => setSource({ kind: "prompt", id })} />
          <EntityPicker kind="agents" variant="popover" ariaLabel="Copy prompt from agent" placeholder="Copy from agent" value={source?.kind === "agent" ? source.id : null} onChange={(id) => setSource({ kind: "agent", id })} />
        </div>
        {source === null ? null : template !== null ? (
          <Button type="button" className="justify-self-start" variant="outline" size="sm" onClick={() => { setDraft(template); setSource(null); }}>Use prompt</Button>
        ) : pending ? (
          <p role="status" className="text-sm text-muted-foreground">Loading prompt</p>
        ) : (
          <p role="status" className="text-sm text-muted-foreground">This prompt is unavailable.</p>
        )}
        <Textarea aria-label="Custom system prompt" rows={8} maxLength={COUNCIL_CONTEXT_LIMIT} value={draft} onChange={(event) => setDraft(event.target.value)} />
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
          <Button type="button" disabled={draft.trim() === ""} onClick={() => onSave(draft.trim())}>Save prompt</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function CouncilPromptRules() {
  return <p className="text-xs text-muted-foreground">
    Catalog agents keep their saved instructions. A Council prompt adds instructions for one member or chair.
    Shared instructions go to everyone, and answer instructions go to the chair. Copied prompt text is saved with the preset.
  </p>;
}

export function CouncilPromptPicker({ title, prompt, disabled, inheritsAgent = false, label = "System prompt", onChange }: Props) {
  const [editing, edit] = useState(false);
  const defaultLabel = inheritsAgent ? "Agent prompt" : "Default prompt";
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button type="button" variant="outline" aria-label={label} disabled={disabled} className="w-full min-w-0 justify-between" />}>
          <FileTextIcon aria-hidden className="text-muted-foreground" />
          <FadeText className="flex-1 text-left">{prompt ? "Council prompt" : defaultLabel}</FadeText><ChevronDownIcon aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-(--anchor-width)">
          <DropdownMenuGroup>
            <DropdownMenuLabel>{inheritsAgent ? "Catalog instructions stay active" : "Optional instructions for this card"}</DropdownMenuLabel>
            <DropdownMenuItem onClick={() => onChange(undefined)}>{defaultLabel}</DropdownMenuItem>
            <DropdownMenuItem onClick={() => edit(true)}>{prompt ? "Edit prompt…" : "Choose or write prompt…"}</DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      {editing ? <PromptEditor title={title} initial={prompt ?? ""} inheritsAgent={inheritsAgent} onSave={(value) => { onChange(value); edit(false); }} onClose={() => edit(false)} /> : null}
    </>
  );
}
