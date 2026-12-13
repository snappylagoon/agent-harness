import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDownIcon, ArrowUpDownIcon, ArrowUpIcon, PlusIcon, SearchIcon } from "lucide-react";
import { lazy, Suspense, useReducer, useState } from "react";

import { LoadNotice } from "@/components/LoadNotice";
import { ProblemAlert } from "@/components/ProblemAlert";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Input } from "@/components/ui/input";
import { Item, ItemContent, ItemDescription, ItemGroup } from "@/components/ui/item";
import { Label } from "@/components/ui/label";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

import { useClient } from "../../client/ClientProvider";
import { loadState } from "../../client/LoadState";
import { keys } from "../../client/Query";
import { Markdown } from "../../features/markdown/Markdown";
import { categoriesOf, mayCreateLabels, sortLabels } from "../../features/memory/Labels";
import { ORIGIN_LABEL, filterFacts, isCurrent, parseTags, sortFacts } from "../../features/memory/Memory";
import { memoryLabelsModeOf } from "../../features/settings/Settings";
import type { Fact, FactSort } from "../../features/memory/Memory";
import { FactDialogEventType, FactDialogKind, NO_FACT_DIALOG, reduceFactDialog } from "./FactDialog";
import type { AddDraft, EditDraft } from "./FactDialog";
import { SessionSelect, useChosenSession } from "../../features/sessions/SessionSelect";
import { messageOf } from "../../lib/Errors";
import { hashParam } from "../../lib/Hash";
import { formatTime } from "../../lib/Format";
import { notifyError, notifySuccess } from "../../lib/Toast";

// Screen 5 (browser half): the facts the agent remembered in a session, and what the person can do with them: add, edit (a new fact takes the
// old one's place, the old one stays as history), remove, and read the history of a fact.

// The labels manager is its own chunk: the facts are the screen's first page.
const LabelsManager = lazy(() => import("../../features/memory/LabelsManager").then((module) => ({ default: module.LabelsManager })));

function FactHistory({ memoryId }: { memoryId: string }) {
  const client = useClient();
  const history = useQuery({ queryKey: keys.memory.history(memoryId), queryFn: () => client.memory.facts.history({ memoryId }) });
  if (history.isError) {
    return (
      <ProblemAlert message={messageOf(history.error)} />
    );
  }
  const older = history.data?.history ?? [];
  return (
    <ItemGroup aria-label="History of the fact" className="gap-2">
      {older.length === 0 && history.isSuccess ? <p className="text-sm text-muted-foreground">This fact was never changed.</p> : null}
      {older.map((version) => (
        <Item key={version.id} variant="outline" size="sm" role="listitem">
          <ItemContent>
            <Markdown>{version.statement}</Markdown>
            <ItemDescription>
              {ORIGIN_LABEL[version.origin]}, {formatTime(version.createdAt)}
            </ItemDescription>
          </ItemContent>
        </Item>
      ))}
    </ItemGroup>
  );
}

function SortHead({ label, column, sort, onSort }: { label: string; column: FactSort["key"]; sort: FactSort | null; onSort: (column: FactSort["key"]) => void }) {
  const active = sort?.key === column ? sort.dir : null;
  return (
    <TableHead aria-sort={active === null ? "none" : active === "asc" ? "ascending" : "descending"}>
      <Button variant="ghost" size="sm" onClick={() => onSort(column)}>
        {label}
        {active === null ? <ArrowUpDownIcon data-icon="inline-end" /> : active === "asc" ? <ArrowUpIcon data-icon="inline-end" /> : <ArrowDownIcon data-icon="inline-end" />}
      </Button>
    </TableHead>
  );
}

export function MemoryScreen() {
  const client = useClient();
  const queries = useQueryClient();
  const [chosen, setChosen] = useState<string | null>(null);
  const sessionId = useChosenSession(chosen, hashParam("session"));
  const [superseded, setSuperseded] = useState(false);
  const [filter, setFilter] = useState("");
  const [sort, setSort] = useState<FactSort | null>(null);
  // One dialog at a time: a single union, not a slot per dialog.
  const [dialog, send] = useReducer(reduceFactDialog, NO_FACT_DIALOG);
  const adding = dialog.kind === FactDialogKind.Add ? dialog.draft : null;
  const editing = dialog.kind === FactDialogKind.Edit ? dialog.draft : null;
  const removing = dialog.kind === FactDialogKind.Remove ? dialog.choice : null;
  const viewing = dialog.kind === FactDialogKind.View ? dialog.fact : null;
  const closeDialog = (kind: FactDialogKind): void => send({ type: FactDialogEventType.Close, kind });
  const changeAdd = (draft: AddDraft): void => send({ type: FactDialogEventType.Change, dialog: { kind: FactDialogKind.Add, draft } });
  const changeEdit = (draft: EditDraft): void => send({ type: FactDialogEventType.Change, dialog: { kind: FactDialogKind.Edit, draft } });

  const facts = useQuery({
    queryKey: keys.memory.facts(sessionId ?? "", superseded),
    queryFn: async () => (await client.memory.facts.list({ sessionId: sessionId!, includeSuperseded: superseded })).items,
    enabled: sessionId !== null,
  });
  const changed = (): void => void queries.invalidateQueries({ queryKey: keys.memory.all });
  // the registry, and what the chosen session lets the model and a person add to it (its effective `operations.memory.options.labels.mode`)
  const labels = useQuery({ queryKey: keys.memory.labels, queryFn: async () => (await client.memory.labels.list({})).items });
  const settings = useQuery({ queryKey: keys.sessions.settings(sessionId ?? ""), queryFn: () => client.sessions.settings.get({ sessionId: sessionId! }), enabled: sessionId !== null });
  const mode = memoryLabelsModeOf((settings.data?.settings.effective ?? null) as Record<string, unknown> | null);
  const categories = categoriesOf(labels.data ?? []);
  const kindNames = categories.length > 0 ? categories.map((label) => label.name) : ["fact"];
  const tagLabels = sortLabels(labels.data ?? []);

  const add = useMutation({
    mutationFn: (draft: { kind: string; newKind: string; statement: string }) =>
      client.memory.facts.add({ sessionId: sessionId!, kind: mayCreateLabels(mode) && draft.newKind.trim() !== "" ? draft.newKind.trim() : draft.kind, statement: draft.statement.trim() }),
    onSuccess: () => {
      closeDialog(FactDialogKind.Add);
      notifySuccess("Fact added.");
      changed();
    },
    onError: notifyError,
  });
  const edit = useMutation({
    mutationFn: (change: { fact: Fact; statement: string; tags: string }) => client.memory.facts.edit({ memoryId: change.fact.id, statement: change.statement, tags: parseTags(change.tags) }),
    onSuccess: () => {
      closeDialog(FactDialogKind.Edit);
      notifySuccess("Fact changed. The old one is kept as history.");
      changed();
    },
    onError: notifyError,
  });
  const remove = useMutation({
    mutationFn: (choice: { fact: Fact; withHistory: boolean }) => client.memory.facts.remove({ sessionId: choice.fact.sessionId, memoryId: choice.fact.id, withHistory: choice.withHistory }),
    onSuccess: () => {
      closeDialog(FactDialogKind.Remove);
      notifySuccess("Fact removed.");
      changed();
    },
    onError: notifyError,
  });

  const items = sortFacts(filterFacts(facts.data ?? [], filter), sort);
  const toggleSort = (column: FactSort["key"]): void =>
    setSort((current) => (current?.key !== column ? { key: column, dir: "asc" } : current.dir === "asc" ? { key: column, dir: "desc" } : null));

  return (
    <Tabs defaultValue={hashParam("tab") === "labels" ? "labels" : "facts"} className="gap-4">
      <div className="flex items-center gap-3">
        <h2 className="text-lg font-semibold">Memory</h2>
        <TabsList>
          <TabsTrigger value="facts">Facts</TabsTrigger>
          <TabsTrigger value="labels">Labels</TabsTrigger>
        </TabsList>
      </div>
      <TabsContent value="labels">
        <Suspense fallback={<Skeleton className="h-40 w-full" />}>
          <LabelsManager />
        </Suspense>
      </TabsContent>
      <TabsContent value="facts" className="flex flex-col gap-4">
      <header className="flex flex-wrap items-center gap-3">
        <SessionSelect value={sessionId} onChange={setChosen} />
        <div className="flex items-center gap-2">
          <Switch id="show-replaced" checked={superseded} onCheckedChange={setSuperseded} />
          <Label htmlFor="show-replaced">Show replaced facts</Label>
        </div>
        <Button className="ml-auto" disabled={sessionId === null} onClick={() => send({ type: FactDialogEventType.Open, dialog: { kind: FactDialogKind.Add, draft: { kind: kindNames.includes("fact") ? "fact" : kindNames[0]!, newKind: "", statement: "" } } })}>
          <PlusIcon data-icon="inline-start" />
          Add fact
        </Button>
      </header>

      <InputGroup className="max-w-sm">
        <InputGroupAddon>
          <SearchIcon />
        </InputGroupAddon>
        <InputGroupInput aria-label="Filter facts" placeholder="Filter by text, kind or tag" value={filter} onChange={(event) => setFilter(event.target.value)} />
      </InputGroup>

      <LoadNotice
        state={loadState(facts)}
        error={facts.error}
        emptyNow={items.length === 0}
        empty={<p className="text-sm text-muted-foreground">{(facts.data ?? []).length === 0 ? "Nothing remembered in this session yet." : "No fact matches the filter."}</p>}
      />
      {items.length === 0 ? null : (
        <Table>
          <TableHeader>
            <TableRow>
              <SortHead label="Fact" column="fact" sort={sort} onSort={toggleSort} />
              <SortHead label="Kind" column="kind" sort={sort} onSort={toggleSort} />
              <SortHead label="Added" column="added" sort={sort} onSort={toggleSort} />
              <TableHead className="w-0" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((fact) => {
              const current = isCurrent(fact);
              return (
                <TableRow key={fact.id} data-fact={fact.id} className={current ? undefined : "opacity-60"}>
                  <TableCell className="whitespace-normal">
                    <Markdown>{fact.statement}</Markdown>
                    <div className="flex flex-wrap gap-1">
                      {fact.tags.map((tag) => (
                        <Badge key={tag} variant="outline">{tag}</Badge>
                      ))}
                      {current ? null : <Badge variant="secondary">replaced by a newer fact</Badge>}
                    </div>
                  </TableCell>
                  <TableCell>
                    <Badge variant="secondary">{fact.kind}</Badge>
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {ORIGIN_LABEL[fact.origin]}, {formatTime(fact.createdAt)}
                  </TableCell>
                  <TableCell>
                    <div className="flex gap-1">
                      {current ? (
                        <Button variant="ghost" size="sm" onClick={() => send({ type: FactDialogEventType.Open, dialog: { kind: FactDialogKind.Edit, draft: { fact, statement: fact.statement, tags: fact.tags.join(", ") } } })}>
                          Edit
                        </Button>
                      ) : null}
                      <Button variant="ghost" size="sm" onClick={() => send({ type: FactDialogEventType.Open, dialog: { kind: FactDialogKind.View, fact } })}>
                        History
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => send({ type: FactDialogEventType.Open, dialog: { kind: FactDialogKind.Remove, choice: { fact, withHistory: false } } })}>
                        Remove
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}

      <Dialog open={adding !== null} onOpenChange={(open) => (open ? undefined : closeDialog(FactDialogKind.Add))}>
        <DialogContent>
          {adding === null ? null : (
            <form
              className="grid gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                add.mutate(adding);
              }}
            >
              <DialogHeader>
                <DialogTitle>Add a fact</DialogTitle>
                <DialogDescription>Something the model should remember in this session.</DialogDescription>
              </DialogHeader>
              <FieldGroup>
                <Field>
                  <FieldLabel>Kind of fact</FieldLabel>
                  <ToggleGroup variant="outline" aria-label="Kind of fact" value={[adding.kind]} onValueChange={(next) => changeAdd({ ...adding, kind: next[0] ?? adding.kind })}>
                    {kindNames.map((kind) => (
                      <ToggleGroupItem key={kind} value={kind}>
                        {kind}
                      </ToggleGroupItem>
                    ))}
                  </ToggleGroup>
                  {mayCreateLabels(mode) ? (
                    <Input aria-label="New kind" placeholder="Or a new kind" value={adding.newKind} onChange={(event) => changeAdd({ ...adding, newKind: event.target.value })} />
                  ) : (
                    <FieldDescription>This session does not allow new kinds. Add one in Memory, Labels.</FieldDescription>
                  )}
                </Field>
                <Field>
                  <FieldLabel htmlFor="new-fact">New fact</FieldLabel>
                  <Textarea id="new-fact" rows={3} placeholder="Something the model should remember" value={adding.statement} onChange={(event) => changeAdd({ ...adding, statement: event.target.value })} />
                </Field>
              </FieldGroup>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => closeDialog(FactDialogKind.Add)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={adding.statement.trim() === "" || add.isPending}>
                  Add
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={editing !== null} onOpenChange={(open) => (open ? undefined : closeDialog(FactDialogKind.Edit))}>
        <DialogContent>
          {editing === null ? null : (
            <form
              className="grid gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                edit.mutate(editing);
              }}
            >
              <DialogHeader>
                <DialogTitle>Edit the fact</DialogTitle>
                <DialogDescription>A new fact takes the place of this one. This one stays as history.</DialogDescription>
              </DialogHeader>
              <FieldGroup>
                <Field>
                  <FieldLabel htmlFor="fact-statement">Fact statement</FieldLabel>
                  <Textarea id="fact-statement" rows={3} value={editing.statement} onChange={(event) => changeEdit({ ...editing, statement: event.target.value })} />
                </Field>
                <Field>
                  <FieldLabel htmlFor={mayCreateLabels(mode) ? "fact-tags" : undefined}>Fact tags</FieldLabel>
                  {tagLabels.length === 0 ? null : (
                    <ToggleGroup variant="outline" multiple aria-label="Existing labels" className="flex-wrap" value={parseTags(editing.tags).filter((tag) => tagLabels.some((label) => label.name === tag))} onValueChange={(next) => changeEdit({ ...editing, tags: [...parseTags(editing.tags).filter((tag) => !tagLabels.some((label) => label.name === tag)), ...next].join(", ") })}>
                      {tagLabels.map((label) => (
                        <ToggleGroupItem key={label.id} value={label.name}>
                          {label.name}
                        </ToggleGroupItem>
                      ))}
                    </ToggleGroup>
                  )}
                  {mayCreateLabels(mode) ? (
                    <Input id="fact-tags" placeholder="comma separated" value={editing.tags} onChange={(event) => changeEdit({ ...editing, tags: event.target.value })} />
                  ) : (
                    <FieldDescription>This session does not allow new labels: choose among the existing ones.</FieldDescription>
                  )}
                </Field>
              </FieldGroup>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => closeDialog(FactDialogKind.Edit)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={editing.statement.trim() === "" || edit.isPending}>
                  Save
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      <AlertDialog open={removing !== null} onOpenChange={(open) => (open ? undefined : closeDialog(FactDialogKind.Remove))}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove this fact?</AlertDialogTitle>
            <AlertDialogDescription>The model forgets it. If it replaced an older fact, the older one comes back.</AlertDialogDescription>
          </AlertDialogHeader>
          <div className="flex items-center gap-2">
            <Checkbox id="remove-history" checked={removing?.withHistory ?? false} onCheckedChange={(checked) => (removing === null ? undefined : send({ type: FactDialogEventType.Change, dialog: { kind: FactDialogKind.Remove, choice: { ...removing, withHistory: checked } } }))} />
            <Label htmlFor="remove-history">Also remove its history</Label>
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => (removing === null || remove.isPending ? undefined : remove.mutate(removing))}>
              Remove for good
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Sheet open={viewing !== null} onOpenChange={(open) => (open ? undefined : closeDialog(FactDialogKind.View))}>
        <SheetContent>
          <SheetHeader>
            <SheetTitle>History of the fact</SheetTitle>
            <SheetDescription>The versions this fact replaced, newest first.</SheetDescription>
          </SheetHeader>
          <div className="overflow-auto px-4 pb-4">{viewing === null ? null : <FactHistory memoryId={viewing.id} />}</div>
        </SheetContent>
      </Sheet>
      </TabsContent>
    </Tabs>
  );
}
