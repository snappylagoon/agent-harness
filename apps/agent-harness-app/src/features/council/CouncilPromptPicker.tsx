import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDownIcon, FileTextIcon } from "lucide-react";
import { COUNCIL_CONTEXT_LIMIT } from "@agent-harness/plugin-council/Ui";

import { FadeText } from "@/components/ui/fade-text";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { EntityPicker } from "@/components/ui/entity-picker";
import { Textarea } from "@/components/ui/textarea";
import { useClient } from "../../client/ClientProvider";

type Props = {
  readonly title: string;
  readonly prompt: string | undefined;
  readonly disabled: boolean;
  readonly onChange: (prompt: string | undefined) => void;
};

type PromptSource = { readonly kind: "prompt" | "agent"; readonly id: string };

function PromptEditor({ title, initial, onSave, onClose }: {
  readonly title: string;
  readonly initial: string;
  readonly onSave: (prompt: string) => void;
  readonly onClose: () => void;
}) {
  const client = useClient();
  const [draft, setDraft] = useState(initial);
  const [source, setSource] = useState<PromptSource | null>(null);
  const text = useQuery({
    queryKey: ["council", "prompt-source", source],
    enabled: source !== null,
    queryFn: async () => {
      if (source?.kind === "prompt") return (await client.prompts.get({ id: source.id })).current.template;
      if (source?.kind === "agent") return (await client.agents.get({ agentId: source.id })).agent.definition["instructions"];
      return null;
    },
    retry: false,
  });
  const template = typeof text.data === "string" && text.data.trim() !== "" && text.data.length <= COUNCIL_CONTEXT_LIMIT ? text.data : null;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>System prompt · {title}</DialogTitle>
          <DialogDescription>Choose an existing prompt or write one for this Council run.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-2 sm:grid-cols-2">
          <EntityPicker kind="prompts" variant="popover" ariaLabel="Existing prompt" placeholder="Choose a prompt" value={source?.kind === "prompt" ? source.id : null} onChange={(id) => setSource({ kind: "prompt", id })} />
          <EntityPicker kind="agents" variant="popover" ariaLabel="Copy prompt from agent" placeholder="Copy from agent" value={source?.kind === "agent" ? source.id : null} onChange={(id) => setSource({ kind: "agent", id })} />
        </div>
        {source === null ? null : template !== null ? (
          <Button type="button" className="justify-self-start" variant="outline" size="sm" onClick={() => { setDraft(template); setSource(null); }}>Use prompt</Button>
        ) : text.isPending ? (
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

export function CouncilPromptPicker({ title, prompt, disabled, onChange }: Props) {
  const [editing, edit] = useState(false);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button type="button" variant="outline" aria-label="System prompt" disabled={disabled} className="w-full min-w-0 justify-between" />}>
          <FileTextIcon aria-hidden className="text-muted-foreground" />
          <FadeText className="flex-1 text-left">{prompt ? "Custom prompt" : "Default prompt"}</FadeText><ChevronDownIcon aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-(--anchor-width)">
          <DropdownMenuItem onClick={() => onChange(undefined)}>Default prompt</DropdownMenuItem>
          <DropdownMenuItem onClick={() => edit(true)}>{prompt ? "Edit prompt…" : "Choose or write prompt…"}</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {editing ? <PromptEditor title={title} initial={prompt ?? ""} onSave={(value) => { onChange(value); edit(false); }} onClose={() => edit(false)} /> : null}
    </>
  );
}
