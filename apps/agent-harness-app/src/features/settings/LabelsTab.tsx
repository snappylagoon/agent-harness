import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Button } from "@/components/ui/button";
import { ChoiceSelect } from "@/components/ui/choice-select";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

import { ProjectSpinner } from "../activity/Spinners";
import { useActiveProjects } from "../activity/useActivity";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { LabelBadge, LabelEditor, useLabelCatalogue } from "../labels/Labels";
import { labelGroups } from "../labels/Model";
import type { CatalogueLabel, LabelCategory } from "../labels/Model";
import { matchesSearch } from "./Collection";

type Catalogue = ReturnType<typeof useLabelCatalogue>;
type Editor =
  | { kind: "label"; label: CatalogueLabel | null; categoryId?: string }
  | { kind: "category"; category: LabelCategory | null }
  | { kind: "delete-category"; category: LabelCategory };

export function LabelsTab() {
  const client = useClient();
  const projects = useQuery({ queryKey: keys.projects.list, queryFn: async () => (await client.projects.list({})).items, retry: false });
  const [projectId, setProjectId] = useState("");
  const active = useActiveProjects();
  return <div className="space-y-4">
    <div className="flex items-center gap-2">
      <ChoiceSelect aria-label="Label scope" value={projectId} onChange={setProjectId}
        options={[{ value: "", label: "Personal labels" }, ...(projects.data ?? []).map((project) => ({ value: project.id, label: project.name, mark: active.has(project.id) ? <ProjectSpinner /> : null }))]} />
      {active.has(projectId) ? <ProjectSpinner /> : null}
    </div>
    <LabelCatalogue key={projectId} projectId={projectId || undefined} />
  </div>;
}

function LabelCatalogue({ projectId }: { projectId?: string }) {
  const catalogue = useLabelCatalogue(projectId);
  const [search, setSearch] = useState("");
  const [editor, setEditor] = useState<Editor | null>(null);
  const close = () => setEditor(null);
  const groups = labelGroups(catalogue.items, catalogue.categories).flatMap((group) => {
    const labels = group.labels.filter((one) => matchesSearch(search, group.name, one.name));
    return labels.length > 0 || (group.id !== "" && matchesSearch(search, group.name)) ? [{ ...group, labels }] : [];
  });
  if (catalogue.error !== null) return <div className="space-y-2"><ProblemAlert message={messageOf(catalogue.error)} /><Button variant="outline" onClick={() => void catalogue.refresh()}>Retry</Button></div>;
  if (!catalogue.ready) return <p role="status" className="text-sm text-muted-foreground">Loading labels…</p>;

  return <div className="space-y-4">
    <div className="flex flex-wrap gap-2">
      <Input type="search" aria-label="Search labels and categories" placeholder="Search labels and categories" className="min-w-40 flex-1" value={search} onChange={(event) => setSearch(event.target.value)} />
      <Button variant="outline" onClick={() => setEditor({ kind: "category", category: null })}>New category</Button>
      <Button onClick={() => setEditor({ kind: "label", label: null })}>New label</Button>
    </div>
    {editor?.kind === "label" ? <LabelEditor key={editor.label?.id ?? editor.categoryId ?? "new"} labels={catalogue} label={editor.label} defaultCategoryId={editor.categoryId} onClose={close} /> : null}
    {groups.length === 0 ? <p className="text-sm text-muted-foreground">{search.trim() === "" ? "No labels or categories yet." : "No labels or categories match."}</p> : null}
    {groups.map((group) => <section key={group.id} className="rounded-lg border">
      <header className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
        <h3 className="text-sm font-medium">{group.name}</h3>
        {group.id === "" ? null : <div className="flex flex-wrap gap-1">
          <Button size="sm" variant="ghost" aria-label={`New label in ${group.name}`} onClick={() => setEditor({ kind: "label", label: null, categoryId: group.id })}>New label</Button>
          <Button size="sm" variant="ghost" aria-label={`Rename category ${group.name}`} onClick={() => setEditor({ kind: "category", category: group })}>Rename</Button>
          <Button size="sm" variant="ghost" aria-label={`Delete category ${group.name}`} onClick={() => setEditor({ kind: "delete-category", category: group })}>Delete</Button>
        </div>}
      </header>
      {group.labels.length === 0 ? <p className="border-t px-3 py-2 text-sm text-muted-foreground">No labels in this category.</p> : <ul>
        {group.labels.map((label) => <li key={label.id} className="flex items-center justify-between gap-2 border-t px-3 py-2">
          <LabelBadge label={label} />
          <Button size="sm" variant="ghost" aria-label={`Edit label ${label.name}`} onClick={() => setEditor({ kind: "label", label })}>Edit</Button>
        </li>)}
      </ul>}
    </section>)}
    {editor === null || editor.kind === "label" ? null : <CategoryDialog catalogue={catalogue} editor={editor} close={close} />}
  </div>;
}

function CategoryDialog({ catalogue, editor, close }: { catalogue: Catalogue; editor: Exclude<Editor, { kind: "label" }>; close: () => void }) {
  const client = useClient();
  const [name, setName] = useState(editor.category?.name ?? "");
  const removing = editor.kind === "delete-category";
  const change = useMutation({
    mutationFn: async () => {
      if (editor.kind === "delete-category") await client.labels.categories.delete({ ...catalogue.scope, categoryId: editor.category.id });
      else if (editor.category === null) await client.labels.categories.create({ ...catalogue.scope, name: name.trim() });
      else await client.labels.categories.rename({ ...catalogue.scope, categoryId: editor.category.id, name: name.trim() });
    },
    onSuccess: async () => { await catalogue.refresh(); close(); },
  });
  return <Dialog open onOpenChange={(open) => { if (!open && !change.isPending) close(); }}>
    <DialogContent scrollable>
      <DialogHeader>
        <DialogTitle>{removing ? `Delete category ${editor.category.name}?` : editor.category === null ? "New category" : "Rename category"}</DialogTitle>
        {removing ? <DialogDescription>Labels in this category will move to Uncategorized and keep their assignments.</DialogDescription> : null}
      </DialogHeader>
      <DialogBody className="space-y-2">
        {removing ? null : <Input aria-label="Category name" maxLength={50} value={name} onChange={(event) => setName(event.target.value)} />}
        {change.error === null ? null : <ProblemAlert message={messageOf(change.error)} />}
      </DialogBody>
      <DialogFooter>
        <Button type="button" variant="outline" disabled={change.isPending} onClick={close}>Cancel</Button>
        <Button type="button" variant={removing ? "destructive" : "default"} disabled={change.isPending || (!removing && name.trim() === "")} onClick={() => change.mutate()}>{removing ? "Delete category" : "Save category"}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
