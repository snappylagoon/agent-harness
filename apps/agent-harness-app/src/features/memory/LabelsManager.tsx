import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { WireErrorCode } from "@agent-harness/client-sdk";
import { LockIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { isRefusal, messageOf } from "../../lib/Errors";
import { notifyError, notifySuccess } from "../../lib/Toast";
import { LABEL_ORIGIN, PURPOSE_LABEL, sortLabels } from "./Labels";
import type { Label } from "./Labels";

// The labels manager of the Memory screen: the tenant's registry, with the system labels locked. A label is added, edited (a system label's
// description only), and removed; a label that facts carry is removed by moving the facts to another label, or by taking it off them.

type Draft = { readonly id: string | null; readonly name: string; readonly purpose: "category" | "tag"; readonly description: string; readonly system: boolean };
type Removal = { readonly label: Label; readonly choice: "reassign" | "strip"; readonly to: string };

const EMPTY: Draft = { id: null, name: "", purpose: "tag", description: "", system: false };

export function LabelsManager() {
  const client = useClient();
  const queries = useQueryClient();
  const labels = useQuery({ queryKey: keys.memory.labels, queryFn: async () => (await client.memory.labels.list({})).items });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [removal, setRemoval] = useState<Removal | null>(null);
  // a label whose facts are all history is "used" for the engine, though it counts none: the removal says so and offers the choice
  const [used, setUsed] = useState(false);
  const changed = (): void => void queries.invalidateQueries({ queryKey: keys.memory.all });

  const save = useMutation({
    mutationFn: (next: Draft) =>
      next.id === null
        ? client.memory.labels.create({ name: next.name.trim(), purpose: next.purpose, description: next.description.trim() })
        : client.memory.labels.update({ labelId: next.id, description: next.description.trim(), ...(next.system ? {} : { name: next.name.trim(), purpose: next.purpose }) }),
    onSuccess: (_result, next) => {
      setDraft(null);
      notifySuccess(next.id === null ? "Label added." : "Label saved.");
      changed();
    },
  });
  const remove = useMutation({
    mutationFn: (choice: Removal) =>
      client.memory.labels.delete({
        labelId: choice.label.id,
        ...(choice.label.usage === 0 && !used ? {} : choice.choice === "reassign" ? { reassignTo: choice.to } : { strip: true }),
      }),
    onSuccess: () => {
      setRemoval(null);
      setUsed(false);
      notifySuccess("Label removed.");
      changed();
    },
    onError: (error) => {
      if ((error as { code?: string }).code === WireErrorCode.MemoryLabelInUse) {
        setUsed(true);
      } else if (isRefusal(error)) {
        notifyError(error);
      }
    },
  });

  const items = sortLabels(labels.data ?? []);
  const others = removal === null ? [] : items.filter((label) => label.id !== removal.label.id);
  const inUse = removal !== null && (removal.label.usage > 0 || used);

  return (
    <section aria-label="Labels" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <p className="max-w-prose text-sm text-muted-foreground">
          The labels a fact may carry: a category is its kind, a tag is a topic. The built-in ones are locked. Where a session allows new labels, the model adds its own here too.
        </p>
        <Button className="ml-auto" onClick={() => setDraft(EMPTY)}>
          <PlusIcon data-icon="inline-start" />
          Add label
        </Button>
      </div>
      {labels.isError ? <ProblemAlert message={messageOf(labels.error)} /> : null}
      {items.length === 0 ? null : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Label</TableHead>
              <TableHead>Use</TableHead>
              <TableHead>Origin</TableHead>
              <TableHead className="text-right">Facts</TableHead>
              <TableHead className="w-0" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((label) => (
              <TableRow key={label.id} data-label={label.name}>
                <TableCell className="whitespace-normal">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{label.name}</span>
                    {label.system ? (
                      <Badge variant="secondary">
                        <LockIcon data-icon="inline-start" />
                        System
                      </Badge>
                    ) : null}
                  </div>
                  {label.description === "" ? null : <p className="text-xs text-muted-foreground">{label.description}</p>}
                </TableCell>
                <TableCell>{PURPOSE_LABEL[label.purpose]}</TableCell>
                <TableCell className="text-muted-foreground">{LABEL_ORIGIN[label.origin]}</TableCell>
                <TableCell className="text-right tabular-nums">{label.usage}</TableCell>
                <TableCell>
                  <div className="flex gap-1">
                    <Button variant="ghost" size="sm" aria-label={`Edit ${label.name}`} onClick={() => setDraft({ id: label.id, name: label.name, purpose: label.purpose, description: label.description, system: label.system })}>
                      Edit
                    </Button>
                    {label.system ? null : (
                      <Button variant="ghost" size="sm" aria-label={`Delete ${label.name}`} onClick={() => setRemoval({ label, choice: "reassign", to: "" })}>
                        Delete
                      </Button>
                    )}
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      <Dialog open={draft !== null} onOpenChange={(open) => (open ? undefined : setDraft(null))}>
        <DialogContent>
          {draft === null ? null : (
            <form
              className="grid gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                save.mutate(draft);
              }}
            >
              <DialogHeader>
                <DialogTitle>{draft.id === null ? "Add a label" : draft.system ? "Edit a system label" : "Edit the label"}</DialogTitle>
                <DialogDescription>
                  {draft.system ? "A system label cannot be renamed or removed. Only its description can change." : "A name is lower case: letters, digits and . _ : / - (at most 64 characters)."}
                </DialogDescription>
              </DialogHeader>
              <FieldGroup>
                <Field>
                  <FieldLabel htmlFor="label-name">Label name</FieldLabel>
                  <Input id="label-name" value={draft.name} disabled={draft.system} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
                </Field>
                <Field>
                  <FieldLabel>Use</FieldLabel>
                  <ToggleGroup variant="outline" aria-label="Use" disabled={draft.system} value={[draft.purpose]} onValueChange={(next) => setDraft({ ...draft, purpose: (next[0] as Draft["purpose"] | undefined) ?? draft.purpose })}>
                    <ToggleGroupItem value="tag">Tag</ToggleGroupItem>
                    <ToggleGroupItem value="category">Category and tag</ToggleGroupItem>
                  </ToggleGroup>
                  <FieldDescription>A category can be the kind of a fact. A tag only marks a topic.</FieldDescription>
                </Field>
                <Field>
                  <FieldLabel htmlFor="label-description">Label description</FieldLabel>
                  <Textarea id="label-description" rows={2} maxLength={300} placeholder="What it means, so the model uses it well" value={draft.description} onChange={(event) => setDraft({ ...draft, description: event.target.value })} />
                </Field>
              </FieldGroup>
              {save.isError ? <ProblemAlert message={messageOf(save.error)} /> : null}
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setDraft(null)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={draft.name.trim() === "" || save.isPending}>
                  {draft.id === null ? "Add" : "Save"}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      <AlertDialog open={removal !== null} onOpenChange={(open) => (open ? undefined : (setRemoval(null), setUsed(false)))}>
        <AlertDialogContent>
          {removal === null ? null : (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle>{`Delete the label ${removal.label.name}?`}</AlertDialogTitle>
                <AlertDialogDescription>
                  {inUse
                    ? `${removal.label.usage === 0 ? "Facts in the history of a session carry it" : removal.label.usage === 1 ? "One fact carries it" : `${removal.label.usage} facts carry it`}. Choose what happens to them.`
                    : "No fact carries it. The label is removed from the list."}
                </AlertDialogDescription>
              </AlertDialogHeader>
              {inUse ? (
                <fieldset className="flex flex-col gap-3">
                  <legend className="sr-only">What happens to the facts</legend>
                  <label className="flex items-start gap-2 text-sm">
                    <input type="radio" name="removal" className="mt-1 accent-primary" checked={removal.choice === "reassign"} onChange={() => setRemoval({ ...removal, choice: "reassign" })} />
                    <span>Move them to another label</span>
                  </label>
                  {removal.choice === "reassign" ? (
                    <Select items={Object.fromEntries(others.map((label) => [label.name, label.name]))} value={removal.to} onValueChange={(to) => setRemoval({ ...removal, to: to as string })}>
                      <SelectTrigger aria-label="Move the facts to" className="w-full max-w-sm">
                        <SelectValue placeholder="Choose a label" />
                      </SelectTrigger>
                      <SelectContent>
                        {others.map((label) => (
                          <SelectItem key={label.id} value={label.name}>{label.name}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : null}
                  <label className="flex items-start gap-2 text-sm">
                    <input type="radio" name="removal" className="mt-1 accent-primary" checked={removal.choice === "strip"} onChange={() => setRemoval({ ...removal, choice: "strip" })} />
                    <span>Take it off the facts (a fact that has it as its kind needs another label)</span>
                  </label>
                </fieldset>
              ) : null}
              {remove.isError ? <ProblemAlert message={messageOf(remove.error)} /> : null}
              <AlertDialogFooter>
                <AlertDialogCancel>Keep it</AlertDialogCancel>
                <Button variant="destructive" disabled={remove.isPending || (inUse && removal.choice === "reassign" && removal.to === "")} onClick={() => remove.mutate(removal)}>
                  Delete label
                </Button>
              </AlertDialogFooter>
            </>
          )}
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
