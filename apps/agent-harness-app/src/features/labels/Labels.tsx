import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, useRef, useState } from "react";
import { TagIcon } from "lucide-react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ChoiceSelect } from "@/components/ui/choice-select";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { useClient } from "../../client/ClientProvider";
import { useFadeScroll } from "../../lib/useFadeScroll";
import { useHorizontalWheel } from "../../lib/HorizontalScroll";
import { messageOf } from "../../lib/Errors";
import { labelGroups, labelKeys, labelsOf, matchesLabels, toggleLabel, UNCATEGORIZED } from "./Model";
import type { CatalogueLabel, LabelCategory, LabelTargetKind } from "./Model";

const EMPTY_LABELS: readonly CatalogueLabel[] = [];
const EMPTY_CATEGORIES: readonly LabelCategory[] = [];

export function useLabelCatalogue(projectId?: string, enabled = true) {
  const client = useClient();
  const queries = useQueryClient();
  const scope = projectId === undefined ? {} : { projectId };
  const list = useQuery({ queryKey: labelKeys.list(projectId), queryFn: () => client.labels.list(scope), retry: false, enabled });
  const data = enabled ? list.data : undefined;
  return { scope, items: data?.items ?? EMPTY_LABELS, categories: data?.categories ?? EMPTY_CATEGORIES, ready: enabled && list.isSuccess, error: enabled ? list.error : null, refresh: () => queries.invalidateQueries({ queryKey: labelKeys.all }) };
}

export function useLabels(targetKind: LabelTargetKind, projectId?: string) {
  const client = useClient();
  const catalogue = useLabelCatalogue(projectId);
  const { scope, items, categories } = catalogue;
  const assignments = useQuery({ queryKey: labelKeys.assignments(targetKind, projectId), queryFn: async () => (await client.labels.assignments.list({ ...scope, targetKind })).items, retry: false });
  const [selected, setSelected] = useState("");
  const links = assignments.data ?? [];
  const filter = items.some((one) => one.id === selected) || categories.some((one) => one.id === selected) ? selected : "";
  const categoryNames = new Map(categories.map((one) => [one.id, one.name]));
  const searchText = (targetId: string) => labelsOf(targetId, items, links).flatMap((one) => [one.name, categoryNames.get(one.categoryId ?? "") ?? ""]).join(" ");
  return {
    ...catalogue, targetKind, links, filter, setSelected, searchText,
    ready: catalogue.ready && assignments.isSuccess,
    error: catalogue.error ?? assignments.error,
    matches: (targetId: string, search: string, ...texts: string[]) => matchesLabels(targetId, filter, search, items, links, ...texts, searchText(targetId)),
  };
}

type Labels = ReturnType<typeof useLabels>;
const Context = createContext<Labels | null>(null);
export const LabelsProvider = Context.Provider;
const useCatalogueLabels = () => useContext(Context);

export function LabelFilter() {
  const labels = useCatalogueLabels();
  if (labels === null) return null;
  return <>
    <Select value={labels.filter} disabled={!labels.ready} onValueChange={(value) => labels.setSelected(value ?? "")}>
      <SelectTrigger aria-label="Filter by label"><SelectValue>{[...labels.items, ...labels.categories].find((one) => one.id === labels.filter)?.name ?? "All labels"}</SelectValue></SelectTrigger>
      <SelectContent>
        <SelectItem value="">All labels</SelectItem>
        {labelGroups(labels.items, labels.categories).map((group) => group.id === "" && group.labels.length === 0 ? null : <SelectGroup key={group.id}>
          {labels.categories.length === 0 ? null : <SelectLabel>{group.name}</SelectLabel>}
          {group.id === "" ? null : <SelectItem value={group.id}>All in {group.name}</SelectItem>}
          {group.labels.map((one) => <SelectItem key={one.id} value={one.id}>{one.name}</SelectItem>)}
        </SelectGroup>)}
      </SelectContent>
    </Select>
    {labels.error === null ? null : <Button type="button" variant="outline" size="sm" title={messageOf(labels.error)} onClick={() => void labels.refresh()}>Retry labels</Button>}
  </>;
}

export function LabelBadge({ label }: { label: CatalogueLabel }) {
  return <Badge variant="outline"><span aria-hidden className="size-2 rounded-full" style={{ backgroundColor: label.color ?? "currentColor" }} />{label.name}</Badge>;
}

function LabelStrip({ labels, name }: { labels: readonly CatalogueLabel[]; name: string }) {
  const strip = useRef<HTMLSpanElement>(null);
  const scroll = useFadeScroll<HTMLSpanElement>({ axis: "x", gutter: "auto", ref: strip });
  useHorizontalWheel(strip);
  return (
    <span ref={scroll.ref} style={scroll.style} onScroll={scroll.onScroll} {...scroll.attributes} tabIndex={0} role="region" aria-label={`Assigned labels for ${name}`}
      className="flex min-w-0 items-center gap-1 overflow-x-auto overflow-y-hidden whitespace-nowrap rounded-sm [scrollbar-width:none] focus-visible:outline-ring">
      {labels.map((label) => <LabelBadge key={label.id} label={label} />)}
    </span>
  );
}

export function TargetLabels({ targetId, name = targetId, readOnly = false, catalogue = false }: { targetId: string; name?: string; readOnly?: boolean; catalogue?: boolean }) {
  const labels = useCatalogueLabels();
  const [open, setOpen] = useState(false);
  if (labels === null) return null;
  const assigned = labelsOf(targetId, labels.items, labels.links);
  return <span className={catalogue ? "flex w-fit max-w-48 items-center gap-1" : "flex flex-wrap items-center gap-1"} data-slot="target-labels" onClick={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
    {catalogue ? (assigned.length > 0 ? <LabelStrip labels={assigned} name={name} /> : null) : assigned.map((label) => <LabelBadge key={label.id} label={label} />)}
    {readOnly ? null : <Button type="button" size={catalogue ? "icon-xs" : "sm"} variant="ghost" className="shrink-0"
      disabled={!labels.ready} aria-label={`Labels for ${name}`} title={`Labels for ${name}`} onClick={() => setOpen(true)}>
      <TagIcon aria-hidden className="size-3" />{catalogue ? null : "Labels"}
    </Button>}
    {open ? <LabelPicker key={targetId} labels={labels} targetId={targetId} name={name} onClose={() => setOpen(false)} /> : null}
  </span>;
}

type EditTarget = { readonly kind: "none" } | { readonly kind: "create" } | { readonly kind: "edit"; readonly label: CatalogueLabel };

function LabelPicker({ labels, targetId, name, onClose }: { labels: Labels; targetId: string; name: string; onClose: () => void }) {
  const client = useClient();
  const [draft, setDraft] = useState(() => labelsOf(targetId, labels.items, labels.links).map((one) => one.id));
  const [search, setSearch] = useState("");
  const [editor, setEditor] = useState<EditTarget>({ kind: "none" });
  const save = useMutation({
    mutationFn: () => client.labels.assignments.set({ ...labels.scope, targetKind: labels.targetKind, targetId, labelIds: draft.filter((id) => labels.items.some((one) => one.id === id)) }),
    onSuccess: async () => { await labels.refresh(); onClose(); },
  });
  const needle = search.trim().toLocaleLowerCase();
  const shown = labelGroups(labels.items, labels.categories).map((group) => ({
    ...group, labels: group.name.toLocaleLowerCase().includes(needle) ? group.labels : group.labels.filter((one) => one.name.toLocaleLowerCase().includes(needle)),
  })).filter((group) => group.labels.length > 0);
  return <Dialog open onOpenChange={(open) => { if (!open && !save.isPending) onClose(); }}>
    <DialogContent scrollable>
      <DialogHeader><DialogTitle>Labels for {name}</DialogTitle><DialogDescription>Select labels, then save. Renaming or deleting a label changes it everywhere in this scope.</DialogDescription></DialogHeader>
      <DialogBody className="space-y-3">
        <Input type="search" aria-label="Search labels" value={search} onChange={(event) => setSearch(event.target.value)} />
        <fieldset disabled={save.isPending} className="flex flex-col gap-2">
          <legend className="sr-only">Assigned labels</legend>
          {shown.map((group) => <div key={group.id} className="flex flex-col gap-2">
            {labels.categories.length === 0 ? null : <h3 className="text-sm font-medium">{group.name}</h3>}
            {group.labels.map((one) => <div key={one.id} className="flex items-center gap-2">
              <label className="flex min-w-0 flex-1 items-center gap-2"><Checkbox aria-label={one.name} checked={draft.includes(one.id)} disabled={save.isPending} onCheckedChange={() => setDraft((now) => toggleLabel(now, one.id))} /><LabelBadge label={one} /></label>
              <Button type="button" variant="ghost" size="sm" aria-label={`Edit label ${one.name}`} onClick={() => setEditor({ kind: "edit", label: one })}>Edit</Button>
            </div>)}
          </div>)}
          {shown.length === 0 ? <p className="text-sm text-muted-foreground">No labels match.</p> : null}
          <Button type="button" variant="outline" onClick={() => setEditor({ kind: "create" })}>New label</Button>
        </fieldset>
        {editor.kind === "none" ? null : <LabelEditor key={editor.kind === "edit" ? editor.label.id : "new"} labels={labels} label={editor.kind === "edit" ? editor.label : null} onClose={() => setEditor({ kind: "none" })} onCreated={(id) => setDraft((now) => [...now, id])} />}
        {save.isError ? <ProblemAlert message={messageOf(save.error)} /> : null}
      </DialogBody>
      <DialogFooter><Button type="button" disabled={save.isPending || editor.kind !== "none"} onClick={() => save.mutate()}>{save.isPending ? "Saving…" : "Save labels"}</Button><Button type="button" variant="outline" disabled={save.isPending} onClick={onClose}>Cancel</Button></DialogFooter>
    </DialogContent>
  </Dialog>;
}

export function LabelEditor({ labels, label, onClose, onCreated, defaultCategoryId }: {
  labels: { scope: { projectId?: string }; categories: readonly LabelCategory[]; refresh: () => Promise<unknown> };
  label: CatalogueLabel | null; onClose: () => void; onCreated?: (id: string) => void; defaultCategoryId?: string;
}) {
  const client = useClient();
  const [name, setName] = useState(label?.name ?? "");
  const [color, setColor] = useState(label?.color ?? "#64748b");
  const [categoryId, setCategoryId] = useState(label?.categoryId ?? defaultCategoryId ?? "");
  const save = useMutation({
    mutationFn: async () => {
      if (label === null) { const result = await client.labels.create({ ...labels.scope, name: name.trim(), color, ...(categoryId === "" ? {} : { categoryId }) }); onCreated?.(result.label.id); }
      else await client.labels.update({ ...labels.scope, labelId: label.id, name: name.trim(), color, ...(categoryId === (label.categoryId ?? "") ? {} : { categoryId: categoryId || null }) });
    },
    onSuccess: async () => { await labels.refresh(); onClose(); },
  });
  const remove = useMutation({ mutationFn: () => client.labels.delete({ ...labels.scope, labelId: label!.id }), onSuccess: async () => { await labels.refresh(); onClose(); } });
  const pending = save.isPending || remove.isPending;
  return <fieldset disabled={pending} className="flex flex-col gap-2 rounded-md border p-3">
    <legend>{label === null ? "New label" : `Edit ${label.name}`}</legend>
    <Input aria-label="Label name" value={name} onChange={(event) => setName(event.target.value)} />
    <label className="flex items-center gap-2 text-sm">Color<input aria-label="Label color" type="color" value={color} onChange={(event) => setColor(event.target.value)} /></label>
    {labels.categories.length === 0 && categoryId === "" ? null : <div className="flex items-center gap-2 text-sm">
      <span>Category</span>
      <ChoiceSelect aria-label="Label category" value={categoryId} onChange={setCategoryId}
        options={[{ value: "", label: UNCATEGORIZED }, ...labels.categories.map((one) => ({ value: one.id, label: one.name }))]} />
    </div>}
    <div className="flex gap-2"><Button type="button" size="sm" disabled={name.trim() === ""} onClick={() => save.mutate()}>Save label</Button><Button type="button" variant="outline" size="sm" onClick={onClose}>Cancel edit</Button></div>
    {label === null ? null : <AlertDialog>
      <AlertDialogTrigger render={<Button type="button" variant="destructive" size="sm" />}>Delete label</AlertDialogTrigger>
      <AlertDialogContent><AlertDialogHeader><AlertDialogTitle>Delete {label.name}?</AlertDialogTitle><AlertDialogDescription>This removes the label and its assignments in this scope.</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>Keep label</AlertDialogCancel><AlertDialogAction onClick={() => remove.mutate()}>Delete label</AlertDialogAction></AlertDialogFooter></AlertDialogContent>
    </AlertDialog>}
    {save.error === null && remove.error === null ? null : <ProblemAlert message={messageOf(save.error ?? remove.error)} />}
  </fieldset>;
}
