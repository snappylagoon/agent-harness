import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { PERSONALITY_SEEDS, personalityPromptSchema } from "@agent-harness/plugin-council/Ui";
import type { PersonalityPrompt } from "@agent-harness/plugin-council/Ui";

import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DocumentView, DocumentViewSwitch, YamlPreview } from "@/components/ui/document-view";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useClient } from "../../client/ClientProvider";
import { messageOf } from "../../lib/Errors";
import { toPreviewYaml } from "../../lib/PreviewYaml";
import { LabelFilter, LabelsProvider, TargetLabels, useLabels } from "../labels/Labels";
import { personalityKey, personalityPrompts, personalityScope, usePersonalities } from "./Personalities";

type Row = { readonly id: string; readonly version: number; readonly data: PersonalityPrompt };
type Editor = { readonly kind: "new"; readonly data: PersonalityPrompt } | { readonly kind: "edit"; readonly row: Row };
type Panel = Editor | { readonly kind: "delete"; readonly row: Row };

const empty = { name: "", text: "" };

function EditPrompt({ editor, close }: { readonly editor: Editor; readonly close: () => void }) {
  const client = useClient();
  const queries = useQueryClient();
  const [draft, setDraft] = useState(editor.kind === "new" ? editor.data : editor.row.data);
  const [view, setView] = useState<DocumentView>(DocumentView.Form);
  const valid = personalityPromptSchema.safeParse(draft).success;
  const save = useMutation({
    mutationFn: async () => {
      const prompts = personalityPrompts(client);
      const data = personalityPromptSchema.parse(draft);
      return editor.kind === "new" ? prompts.create(data, personalityScope)
        : prompts.update(editor.row.id, data, { ...personalityScope, version: editor.row.version });
    },
    onSuccess: async () => { await queries.invalidateQueries({ queryKey: personalityKey }); close(); },
  });
  return <Dialog open onOpenChange={(open) => { if (!open && !save.isPending) close(); }}>
    <DialogContent scrollable className="sm:max-w-2xl" data-document-dialog="">
      <DialogHeader>
        <DialogTitle>{editor.kind === "new" ? "New personality" : "Edit personality"}</DialogTitle>
        <DialogDescription>These instructions apply when an agent uses this personality.</DialogDescription>
        <DocumentViewSwitch value={view} onChange={setView} disabled={save.isPending} />
      </DialogHeader>
      <form data-dialog-form="" onSubmit={(event) => {
        event.preventDefault();
        if (valid && !save.isPending) save.mutate();
      }}>
        <DialogBody className="space-y-3">
          {view === DocumentView.Form ? <>
            <label className="block space-y-1">Name<Input value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></label>
            <label className="block space-y-1">Instructions<Textarea rows={8} value={draft.text} onChange={(event) => setDraft({ ...draft, text: event.target.value })} /></label>
          </> : <YamlPreview label="Personality YAML" text={toPreviewYaml(draft)} />}
          {save.isError ? <p role="alert" className="text-sm text-destructive">{messageOf(save.error)}</p> : null}
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={save.isPending} onClick={close}>Cancel</Button>
          <Button type="submit" disabled={!valid || save.isPending}>Save personality</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}

function DeletePrompt({ row, close }: { readonly row: Row; readonly close: () => void }) {
  const client = useClient();
  const queries = useQueryClient();
  const remove = useMutation({
    mutationFn: () => personalityPrompts(client).delete(row.id, personalityScope),
    onSuccess: async () => { await queries.invalidateQueries({ queryKey: personalityKey }); close(); },
  });
  return <Dialog open onOpenChange={(open) => { if (!open && !remove.isPending) close(); }}>
    <DialogContent scrollable>
      <DialogHeader>
        <DialogTitle>Delete {row.data.name}?</DialogTitle>
        <DialogDescription>This personality will be unavailable for new turns.</DialogDescription>
      </DialogHeader>
      {remove.isError ? <DialogBody><p role="alert" className="text-sm text-destructive">{messageOf(remove.error)}</p></DialogBody> : null}
      <DialogFooter>
        <Button type="button" variant="outline" disabled={remove.isPending} onClick={close}>Cancel</Button>
        <Button type="button" variant="destructive" disabled={remove.isPending} onClick={() => remove.mutate()}>Delete personality</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

export function PersonalityLibrary() {
  const prompts = usePersonalities();
  const labels = useLabels("prompt");
  const [search, setSearch] = useState("");
  const [panel, setPanel] = useState<Panel | null>(null);
  const close = () => setPanel(null);
  const filtered = (prompts.data ?? []).filter(({ id, data }) => labels.matches(`personality:${id}`, search, data.name, data.text));
  return <section aria-label="Personality prompts" className="space-y-3">
    <LabelsProvider value={labels}>
      <div className="flex flex-wrap gap-2">
        <Input aria-label="Search personalities" placeholder="Search personalities" value={search} className="max-w-72" onChange={(event) => setSearch(event.target.value)} />
        <LabelFilter />
        <Button type="button" onClick={() => setPanel({ kind: "new", data: empty })}>New personality</Button>
      </div>
      {prompts.isPending ? <p role="status">Loading personalities</p> : null}
      {prompts.isError ? <p role="alert">{messageOf(prompts.error)} <Button type="button" variant="outline" onClick={() => void prompts.refetch()}>Retry</Button></p> : null}
      {prompts.isSuccess && filtered.length === 0 ? <p className="text-muted-foreground">No personalities found.</p> : null}
      <ul className="space-y-2">
        {filtered.map((row) => <li key={row.id} className="space-y-2 rounded-lg border p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-medium">{row.data.name}</h3>
            <div className="flex flex-wrap gap-1">
              <TargetLabels catalogue targetId={`personality:${row.id}`} name={row.data.name} />
              <Button type="button" size="sm" variant="outline" aria-label={`Edit ${row.data.name}`} onClick={() => setPanel({ kind: "edit", row })}>Edit</Button>
              <Button type="button" size="sm" variant="ghost" aria-label={`Copy ${row.data.name}`} onClick={() => setPanel({ kind: "new", data: { ...row.data, name: `${row.data.name.slice(0, 75)} copy` } })}>Copy</Button>
              {PERSONALITY_SEEDS.some((seed) => seed.id === row.id) ? null : <Button type="button" size="sm" variant="ghost" aria-label={`Delete ${row.data.name}`} onClick={() => setPanel({ kind: "delete", row })}>Delete</Button>}
            </div>
          </div>
          <p className="line-clamp-3 whitespace-pre-wrap text-sm text-muted-foreground">{row.data.text}</p>
        </li>)}
      </ul>
    </LabelsProvider>
    {panel === null ? null : panel.kind === "delete" ? <DeletePrompt row={panel.row} close={close} /> : <EditPrompt editor={panel} close={close} />}
  </section>;
}
