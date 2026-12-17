import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckIcon, CopyIcon, DownloadIcon, UploadIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { isAgentError } from "@agent-harness/client-sdk";

import { ProblemAlert } from "@/components/ProblemAlert";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EntityPicker } from "@/components/ui/entity-picker";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";

import { useClient } from "../../client/ClientProvider";
import { HistoryPanel } from "../history/HistoryPanel";
import { VersionKeyList } from "../history/VersionList";
import { useDocumentSource } from "../history/useVersions";
import { FIELD_STORAGE_KEY, ModelPicker } from "../models/ModelPicker";
import { useAgentList } from "../pickers/Hooks";
import { messageOf } from "../../lib/Errors";
import { notifySuccess } from "../../lib/Toast";
import { useCopied } from "../../lib/UseCopied";
import { native } from "../../native/Native";
import { navigate } from "../../router/Router";
import { ACCESS_CHOICES, NEW_DEFINITION, copyOf, definitionOf, formOf, missingLines, missingText, originLabel, searchTexts, words } from "./Agents";
import type { AgentForm, AgentMissing, AgentRow, Definition } from "./Agents";
import { matchesSearch } from "./Collection";
import { ModelText } from "../models/AiIcon";
import { HistoryDialog } from "./HistoryDialog";
import { CollectionToolbar, useCollectionView } from "./CollectionToolbar";
import { settingsAddress } from "./SettingsNav";
import { CollectionCard, CollectionGrid } from "./CollectionGrid";
import { ScrollPages } from "./ScrollPages";

// The Agents tab of the settings screen (docs/AGENTS.md, "In the app"): <search> <list or grid> <Import> <New agent>, then the agents of the catalogue with
// their origin as a badge. An agent of the user's or a project's folder opens in the editor (a form next to the YAML of the same document); a shipped or a
// bundle's opens read-only, with "Duplicate to edit". Export gives the YAML to copy or download, with the skills inlined when asked; Import reads YAML from a
// text box or a file and says what the agent needs that this machine lacks before anything is written. An agent never carries a command, an address or a path.

/** What this machine lacks for an agent, as a panel (nothing when it lacks nothing). */
export function MissingPanel({ missing }: { missing: AgentMissing }) {
  const lines = missingLines(missing);
  if (lines.length === 0) {
    return null;
  }
  const fromBundles = missing.skills.filter((name) => name.includes(":"));
  return (
    <section aria-label="Needs on this machine" className="rounded-md border border-amber-600 p-3 text-sm dark:border-amber-400">
      <h4 className="font-medium">Missing on this machine</h4>
      <p className="mt-1 text-muted-foreground">The agent names these and this machine does not have them. It cannot be chosen for a session until they are there.</p>
      <ul className="mt-2 flex flex-col gap-1">
        {lines.map((line) => (
          <li key={line.kind}>
            {line.kind}: {line.names.map((name) => <code key={name} className="mr-1 text-xs">{name}</code>)}
          </li>
        ))}
      </ul>
      {fromBundles.length === 0 ? null : (
        <div className="mt-3 flex flex-col gap-2" aria-label="Skills of a bundle">
          <p>
            {fromBundles.map((name) => <code key={name} className="mr-1 text-xs">{name}</code>)} belong{fromBundles.length === 1 ? "s" : ""} to a bundle ({[...new Set(fromBundles.map((name) => name.slice(0, name.indexOf(":"))))].join(", ")}). Nothing is installed for you: add the bundle in Skills, then the agent can be used.
          </p>
          <Button type="button" variant="outline" size="sm" className="w-fit" onClick={() => navigate(settingsAddress("skills"))}>
            Open Skills to add it
          </Button>
        </div>
      )}
    </section>
  );
}

const refreshKey = ["agents"] as const;

function Badges({ agent }: { agent: AgentRow }) {
  return (
    <span className="flex flex-wrap gap-1">
      <Badge variant="outline" data-slot="agent-origin">{originLabel(agent.origin)}</Badge>
      {agent.version === null ? null : <Badge variant="secondary" data-slot="agent-version">v {agent.version}</Badge>}
      {missingText(agent.missing) === "" ? null : <Badge variant="outline" className="border-amber-600 text-amber-700 dark:border-amber-400 dark:text-amber-400">Missing on this machine</Badge>}
    </span>
  );
}

type Act = { readonly open: (agent: AgentRow) => void; readonly exportIt: (agent: AgentRow) => void; readonly remove: (agent: AgentRow) => void };

function Actions({ agent, act, busy }: { agent: AgentRow; act: Act; busy: boolean }) {
  return (
    <span className="flex items-center gap-2">
      <Button type="button" size="sm" variant="outline" aria-label={`${agent.canEdit ? "Edit" : "View"} ${agent.id}`} onClick={() => act.open(agent)}>
        {agent.canEdit ? "Edit" : "View"}
      </Button>
      <Button type="button" size="sm" variant="ghost" aria-label={`Export ${agent.id}`} onClick={() => act.exportIt(agent)}>
        Export
      </Button>
      {agent.canEdit ? (
        <AlertDialog>
          <AlertDialogTrigger render={<Button type="button" size="sm" variant="ghost" disabled={busy} aria-label={`Delete ${agent.id}`} />}>Delete</AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete {agent.name}?</AlertDialogTitle>
              <AlertDialogDescription>Its file is removed. A session that already runs as it keeps the copy it started with. Export it first to keep it.</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Keep it</AlertDialogCancel>
              <AlertDialogAction onClick={() => act.remove(agent)}>Delete</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}
    </span>
  );
}

/** The name as the one tab stop of its row or card: Enter opens the same editor or view as the Edit or View button, as a click on the rest of the row does. */
function NameButton({ agent, act }: { agent: AgentRow; act: Act }) {
  return (
    <button type="button" className="text-left font-medium hover:underline focus-visible:underline focus-visible:outline-none" onClick={() => act.open(agent)}>
      {agent.name}
    </button>
  );
}

function AgentsTable({ agents, act, acting }: { agents: readonly AgentRow[]; act: Act; acting: string | null }) {
  return (
    <Table aria-label="Agents list">
      <TableHeader>
        <TableRow>
          <TableHead>Name</TableHead>
          <TableHead>Description</TableHead>
          <TableHead>Model</TableHead>
          <TableHead className="text-right">Actions</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {agents.map((agent) => (
          <TableRow key={agent.id} data-agent={agent.id} onActivate={() => act.open(agent)}>
            <TableCell className="align-top">
              <div><NameButton agent={agent} act={act} /></div>
              <div className="mt-1"><Badges agent={agent} /></div>
            </TableCell>
            <TableCell className="max-w-80 align-top whitespace-normal text-muted-foreground">{agent.description}</TableCell>
            <TableCell className="align-top text-muted-foreground"><ModelText address={agent.model} empty="The session's own" /></TableCell>
            <TableCell className="text-right align-top"><span className="inline-flex"><Actions agent={agent} act={act} busy={acting === agent.id} /></span></TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function AgentsGrid({ agents, act, acting }: { agents: readonly AgentRow[]; act: Act; acting: string | null }) {
  return (
    <CollectionGrid aria-label="Agents grid">
      {agents.map((agent) => (
        <CollectionCard key={agent.id} data-agent={agent.id} onActivate={() => act.open(agent)}>
          <NameButton agent={agent} act={act} />
          <Badges agent={agent} />
          <p className="text-sm text-muted-foreground">{agent.description}</p>
          <p className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">Model: <ModelText address={agent.model} empty="the session's own" /></p>
          <div className="mt-auto pt-1"><Actions agent={agent} act={act} busy={acting === agent.id} /></div>
        </CollectionCard>
      ))}
    </CollectionGrid>
  );
}

/** The fields that name entities of this machine, chosen from a list: the form keeps them as comma strings, the picker reads and writes the names. */
const ENTITY_FIELDS: readonly { readonly key: "skills" | "mcp" | "tools"; readonly kind: "skills" | "mcp" | "tools"; readonly label: string; readonly hint: string; readonly placeholder: string }[] = [
  { key: "skills", kind: "skills", label: "Skills", hint: "Skills this machine has. A name it lacks stays, marked. A skill that travels inside the file is kept as it is.", placeholder: "Choose skills" },
  { key: "mcp", kind: "mcp", label: "MCP servers", hint: "Servers connected in the MCP tab. The agent never creates a server.", placeholder: "Choose MCP servers" },
  { key: "tools", kind: "tools", label: "Tools", hint: "Only these tools are offered. Left empty, the session's tools are not narrowed.", placeholder: "Choose tools" },
];

/** The history of one user-owned agent, inline in its editor: a restore reads the agent's list and detail again, then closes the editor. */
function AgentHistory({ agent, onRestored }: { agent: AgentRow; onRestored: () => void }) {
  const source = useDocumentSource("agent", `${agent.origin}:${agent.id}`);
  return (
    <section aria-label="History of the agent">
      <HistoryPanel source={source} invalidate={[refreshKey]} onRestored={onRestored} />
    </section>
  );
}

/** The editor: a form and the YAML of the same document, one shown at a time; switching asks the engine to read the side being left, so the two always say the same. */
function Editor({ agent, start, taken, onClose, onSaved }: { agent: AgentRow | null; start: Definition; taken: readonly string[]; onClose: () => void; onSaved: () => void }) {
  const client = useClient();
  const readOnly = agent !== null && !agent.canEdit;
  const [base, setBase] = useState<Definition>(start);
  const [form, setForm] = useState<AgentForm>(() => formOf(start));
  const [yaml, setYaml] = useState("");
  const [mode, setMode] = useState<"form" | "yaml">("form");
  const [missing, setMissing] = useState<AgentMissing | null>(agent?.missing ?? null);
  const [problems, setProblems] = useState<readonly string[]>([]);
  const [duplicating, setDuplicating] = useState(false);
  const [history, setHistory] = useState(false);
  const editingId = agent !== null && agent.canEdit ? agent.id : undefined;
  const view = readOnly && !duplicating;

  const check = useMutation({
    mutationFn: async (input: { yaml: string } | { definition: Definition }) => await client.agents.import({ ...input, save: false, scope: "user" }),
  });
  const sideOf = async (to: "form" | "yaml"): Promise<void> => {
    const out = await check.mutateAsync(mode === "form" ? { definition: definitionOf(form, base) } : { yaml });
    if (!out.valid || out.preview === null) {
      setProblems(out.errors.map((one) => (one.path === "" ? one.message : `${one.path}: ${one.message}`)));
      return;
    }
    setProblems([]);
    setMissing(out.preview.missing);
    setBase(out.preview.definition);
    setForm(formOf(out.preview.definition));
    setYaml(out.preview.yaml);
    setMode(to);
  };

  const save = useMutation({
    mutationFn: async () => {
      const source = mode === "form" ? { definition: definitionOf(form, base) } : { yaml };
      return await client.agents.save({ ...source, ...(editingId === undefined || duplicating ? {} : { agentId: editingId }), scope: "user" });
    },
    onSuccess: (out) => {
      notifySuccess(`Saved ${out.agent.name}.`);
      onSaved();
    },
  });
  const set = (key: keyof AgentForm, value: string): void => setForm((now) => ({ ...now, [key]: value }));
  const duplicate = (): void => {
    const copy = copyOf(base, taken);
    setBase(copy);
    setForm(formOf(copy));
    setYaml("");
    setDuplicating(true);
    setMode("form");
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{agent === null ? "New agent" : view ? agent.name : duplicating ? "Duplicate agent" : `Edit ${agent.name}`}</DialogTitle>
          <DialogDescription>
            {view ? "A shipped or bundle agent cannot be edited. Duplicate it to make your own." : "The form and the YAML are the same document. The file never carries a command, an address or a secret."}
          </DialogDescription>
        </DialogHeader>
        <div className="flex gap-2" role="group" aria-label="Editor view">
          <Button type="button" size="sm" variant={mode === "form" ? "default" : "outline"} aria-pressed={mode === "form"} disabled={check.isPending} onClick={() => (mode === "form" ? undefined : void sideOf("form"))}>
            Form
          </Button>
          <Button type="button" size="sm" variant={mode === "yaml" ? "default" : "outline"} aria-pressed={mode === "yaml"} disabled={check.isPending} onClick={() => (mode === "yaml" ? undefined : void sideOf("yaml"))}>
            YAML
          </Button>
        </div>
        {mode === "form" ? (
          <form
            aria-label="Agent form"
            onSubmit={(event) => {
              event.preventDefault();
              save.mutate();
            }}
          >
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="agent-name">Name</FieldLabel>
                <Input id="agent-name" value={form.agent} readOnly={view} placeholder="code-reviewer" onChange={(event) => set("agent", event.target.value)} />
                <FieldDescription>Lowercase words joined by hyphens. It is the file name and the id in the picker.</FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="agent-description">Description</FieldLabel>
                <Input id="agent-description" value={form.description} readOnly={view} placeholder="What it is for" onChange={(event) => set("description", event.target.value)} />
                <FieldDescription>One line. The picker shows it.</FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="agent-instructions">Instructions</FieldLabel>
                <Textarea id="agent-instructions" rows={6} value={form.instructions} readOnly={view} onChange={(event) => set("instructions", event.target.value)} />
              </Field>
              <Field>
                <FieldLabel htmlFor="agent-model">Model</FieldLabel>
                <ModelPicker id="agent-model" ariaLabel="Model" variant="field" storageKey={FIELD_STORAGE_KEY} value={form.model} emptyLabel="The session's own model" disabled={view} onChange={(address) => set("model", address)} />
                <FieldDescription>The model the agent asks for. Left empty, the session's own model is used.</FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="agent-browser-profile">Browser profile</FieldLabel>
                <EntityPicker allowUnknown clearLabel="No profile" kind="browser_profiles" id="agent-browser-profile" ariaLabel="Browser profile" placeholder="No profile" value={form.browserProfile === "" ? null : form.browserProfile} disabled={view} onChange={(name) => set("browserProfile", name)} />
                <FieldDescription>Limits which sites the agent's browser may open. It narrows the session type's profile, never widens it. A name that does not exist adds no restriction.</FieldDescription>
              </Field>
              {ENTITY_FIELDS.map((one) => (
                <Field key={one.key}>
                  <FieldLabel htmlFor={`agent-${one.key}`}>{one.label}</FieldLabel>
                  <EntityPicker multiple allowUnknown kind={one.kind} id={`agent-${one.key}`} ariaLabel={one.label} placeholder={one.placeholder} value={words(form[one.key])} disabled={view} onChange={(names) => set(one.key, names.join(", "))} />
                  <FieldDescription>{one.hint}</FieldDescription>
                </Field>
              ))}
              <Field>
                <FieldLabel htmlFor="agent-access">Tool access</FieldLabel>
                <NativeSelect id="agent-access" value={form.access} disabled={view} onChange={(event) => set("access", event.target.value)}>
                  {ACCESS_CHOICES.map((one) => (
                    <NativeSelectOption key={one.value} value={one.value}>{one.label}</NativeSelectOption>
                  ))}
                </NativeSelect>
                <FieldDescription>The most a tool may do. An agent can only narrow what the session allows.</FieldDescription>
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field>
                  <FieldLabel htmlFor="agent-max-steps">Step limit</FieldLabel>
                  <Input id="agent-max-steps" inputMode="numeric" value={form.maxSteps} readOnly={view} onChange={(event) => set("maxSteps", event.target.value)} />
                </Field>
                <Field>
                  <FieldLabel htmlFor="agent-max-seconds">Time limit (seconds)</FieldLabel>
                  <Input id="agent-max-seconds" inputMode="numeric" value={form.maxSeconds} readOnly={view} onChange={(event) => set("maxSeconds", event.target.value)} />
                </Field>
              </div>
            </FieldGroup>
          </form>
        ) : (
          <Textarea aria-label="Agent YAML" className="min-h-64 font-mono text-xs" spellCheck={false} value={yaml} readOnly={view} onChange={(event) => setYaml(event.target.value)} />
        )}
        {missing === null ? null : <MissingPanel missing={missing} />}
        {problems.length > 0 ? (
          <ul className="text-sm text-destructive" role="alert" aria-label="Problems in the agent">
            {problems.map((one) => (
              <li key={one}>{one}</li>
            ))}
          </ul>
        ) : null}
        {save.isError ? <ProblemAlert message={messageOf(save.error)} /> : null}
        {check.isError ? <ProblemAlert message={messageOf(check.error)} /> : null}
        {history && agent !== null && editingId !== undefined ? <AgentHistory agent={agent} onRestored={onSaved} /> : null}
        <DialogFooter>
          {agent !== null && editingId !== undefined && !duplicating ? (
            <Button type="button" variant="outline" aria-pressed={history} onClick={() => setHistory(!history)}>History</Button>
          ) : null}
          {view ? (
            <Button type="button" onClick={duplicate}>Duplicate to edit</Button>
          ) : (
            <Button type="button" disabled={save.isPending} onClick={() => save.mutate()}>
              {save.isPending ? <Spinner className="mr-1 size-3.5" /> : null}
              Save agent
            </Button>
          )}
          <Button type="button" variant="outline" onClick={onClose}>{view ? "Close" : "Cancel"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Opens the editor on the definition the engine holds (a shipped or a bundle's too: read-only). */
function EditorOf({ agent, taken, onClose, onSaved }: { agent: AgentRow; taken: readonly string[]; onClose: () => void; onSaved: () => void }) {
  const client = useClient();
  const detail = useQuery({ queryKey: ["agents", "get", agent.id], queryFn: async () => (await client.agents.get({ agentId: agent.id })).agent, retry: false });
  if (detail.isError) {
    return (
      <Dialog open onOpenChange={onClose}>
        <DialogContent><ProblemAlert message={messageOf(detail.error)} /></DialogContent>
      </Dialog>
    );
  }
  if (detail.data === undefined) {
    return null;
  }
  return <Editor agent={agent} start={detail.data.definition as Definition} taken={taken} onClose={onClose} onSaved={onSaved} />;
}

function ExportDialog({ agent, onClose }: { agent: AgentRow; onClose: () => void }) {
  const client = useClient();
  const [withSkills, setWithSkills] = useState(false);
  const { copied, copy } = useCopied();
  const out = useQuery({ queryKey: ["agents", "export", agent.id, withSkills], queryFn: async () => await client.agents.export({ agentId: agent.id, includeSkills: withSkills }), retry: false });
  const download = (): void => {
    if (out.data === undefined) {
      return;
    }
    const url = URL.createObjectURL(new Blob([out.data.yaml], { type: "application/yaml" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = out.data.fileName;
    link.click();
    URL.revokeObjectURL(url);
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Export {agent.name}</DialogTitle>
          <DialogDescription>The text of its file, to share. It holds no command, address, path or secret.</DialogDescription>
        </DialogHeader>
        <Field orientation="horizontal">
          <Switch id="agent-include-skills" checked={withSkills} onCheckedChange={setWithSkills} aria-label="Include skills" />
          <FieldLabel htmlFor="agent-include-skills">Include skills</FieldLabel>
        </Field>
        <FieldDescription>Write the skills it names inside the file, so the person who imports it does not need them. Secret references that belong to this machine become placeholder names.</FieldDescription>
        {out.isError ? <ProblemAlert message={messageOf(out.error)} /> : null}
        {out.isPending ? <Spinner className="size-4" /> : null}
        {out.data === undefined ? null : (
          <>
            <Textarea aria-label="Exported YAML" className="min-h-48 font-mono text-xs" readOnly spellCheck={false} value={out.data.yaml} />
            {out.data.omitted.length === 0 ? null : (
              <p className="text-sm text-muted-foreground" role="status">
                Left as references: {out.data.omitted.map((one) => `${one.name} (${one.reason})`).join(", ")}.
              </p>
            )}
          </>
        )}
        <DialogFooter>
          <Button type="button" disabled={out.data === undefined} onClick={() => void copy(out.data?.yaml ?? "")}>
            {copied ? <CheckIcon aria-hidden="true" data-icon="inline-start" /> : <CopyIcon aria-hidden="true" data-icon="inline-start" />}
            {copied ? "Copied" : "Copy YAML"}
          </Button>
          <Button type="button" variant="outline" disabled={out.data === undefined} onClick={download}>
            <DownloadIcon aria-hidden="true" data-icon="inline-start" />
            Download
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Import: YAML from a text box or a file; checked by the engine, shown with what is missing here, written only when asked. */
export function ImportDialog({ onClose, onSaved, initial = "" }: { onClose: () => void; onSaved: () => void; initial?: string }) {
  const client = useClient();
  const [text, setText] = useState(initial);
  const check = useMutation({ mutationFn: async () => await client.agents.import({ yaml: text, save: false, scope: "user" }) });
  // a file handed over from the Skills tab is checked at once
  useEffect(() => {
    if (initial.trim() !== "") {
      check.mutate();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const save = useMutation({
    mutationFn: async () => await client.agents.import({ yaml: text, save: true, scope: "user" }),
    onSuccess: (out) => {
      notifySuccess(`Imported ${out.saved?.name ?? "the agent"}.`);
      onSaved();
    },
  });
  const choose = async (): Promise<void> => {
    const [file] = await native.pickFiles();
    if (file instanceof File) {
      setText(await file.text());
      check.reset();
    }
  };
  const result = check.data;
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Import an agent</DialogTitle>
          <DialogDescription>Paste the YAML of an agent or choose its file. It is checked first, and nothing is written until you save it. Importing never connects a server or runs anything.</DialogDescription>
        </DialogHeader>
        <Textarea
          aria-label="Agent YAML to import"
          className="min-h-48 font-mono text-xs"
          spellCheck={false}
          placeholder={"version: 1\nagent: my-agent\ndescription: What it is for\ninstructions: What it does."}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            check.reset();
          }}
        />
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" onClick={() => void choose()}>
            <UploadIcon aria-hidden="true" data-icon="inline-start" />
            Choose a file
          </Button>
          <Button type="button" disabled={text.trim() === "" || check.isPending} onClick={() => check.mutate()}>
            {check.isPending ? <Spinner className="mr-1 size-3.5" /> : null}
            Check
          </Button>
        </div>
        {check.isError ? <ProblemAlert message={messageOf(check.error)} /> : null}
        {result === undefined ? null : result.valid && result.preview !== null ? (
          <section aria-label="Import check" className="flex flex-col gap-3 text-sm">
            <p>
              <strong>{result.preview.name}</strong>: {result.preview.description}
            </p>
            {result.exists ? <p className="text-destructive" role="alert">An agent named {result.preview.name} already exists. Rename it in the YAML to import this one.</p> : null}
            <MissingPanel missing={result.preview.missing} />
            {missingLines(result.preview.missing).length === 0 ? <p className="text-muted-foreground">This machine has everything the agent names.</p> : null}
          </section>
        ) : (
          <ul className="text-sm text-destructive" role="alert" aria-label="Problems in the file">
            {result.errors.map((one) => (
              <li key={`${one.path}${one.message}`}>{one.path === "" ? one.message : `${one.path}: ${one.message}`}</li>
            ))}
          </ul>
        )}
        {save.isError ? <ProblemAlert message={messageOf(save.error)} /> : null}
        <DialogFooter>
          <Button type="button" disabled={result === undefined || !result.valid || result.exists || save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? <Spinner className="mr-1 size-3.5" /> : null}
            Save to my agents
          </Button>
          <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The agents that have a history and are gone (`versions.keys`, deleted ones): one can be opened and restored from its history. */
function DeletedAgents({ onRestored }: { onRestored: () => void }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <section aria-label="Deleted agents">
      <VersionKeyList kind="agent" deletedOnly onPick={setOpen} />
      {open === null ? null : (
        <HistoryDialog
          kind="agent"
          documentKey={open}
          title={`History of ${open}`}
          invalidate={[refreshKey]}
          onClose={() => setOpen(null)}
          onRestored={() => {
            setOpen(null);
            onRestored();
          }}
        />
      )}
    </section>
  );
}

/** A host with no `agents-directory` plugin has no catalogue: the tab says what to add, not that something failed. */
const notConfigured = (error: unknown): boolean => isAgentError(error) && (error.status === 501 || error.code === "method_not_found");

type Dialogs = { readonly kind: "none" } | { readonly kind: "new" } | { readonly kind: "import" } | { readonly kind: "edit"; readonly agent: AgentRow } | { readonly kind: "export"; readonly agent: AgentRow };

export function AgentsTab() {
  const client = useClient();
  const queries = useQueryClient();
  const [search, setSearch] = useState("");
  const [view, setView] = useCollectionView("agents");
  const [dialog, setDialog] = useState<Dialogs>({ kind: "none" });
  const [acting, setActing] = useState<string | null>(null);
  const [deleted, setDeleted] = useState(false);
  const list = useAgentList();
  const refresh = (): Promise<void> => queries.invalidateQueries({ queryKey: refreshKey });
  const remove = useMutation({
    mutationFn: async (agent: AgentRow) => {
      setActing(agent.id);
      return await client.agents.delete({ agentId: agent.id });
    },
    onSuccess: () => notifySuccess("Agent deleted."),
    onSettled: async () => {
      setActing(null);
      await refresh();
    },
  });
  const act: Act = { open: (agent) => setDialog({ kind: "edit", agent }), exportIt: (agent) => setDialog({ kind: "export", agent }), remove: (agent) => remove.mutate(agent) };
  const unavailable = list.isError && notConfigured(list.error);
  const shown = (list.data ?? []).filter((agent) => matchesSearch(search, ...searchTexts(agent)));
  const saved = (): void => {
    setDialog({ kind: "none" });
    void refresh();
  };
  const close = (): void => setDialog({ kind: "none" });
  const taken = (list.data ?? []).map((agent) => agent.id);
  return (
    <section aria-label="Agents">
      <CollectionToolbar
        noun="agents"
        search={search}
        onSearch={setSearch}
        view={view}
        onView={setView}
        newLabel="New agent"
        onNew={() => setDialog({ kind: "new" })}
        newDisabled={unavailable}
        newHint="This engine has no agents catalogue"
        onRefresh={() => void refresh()}
        refreshing={list.isFetching}
        extra={
          <>
            <Button type="button" variant="outline" disabled={unavailable} onClick={() => setDialog({ kind: "import" })}>
              <UploadIcon aria-hidden="true" data-icon="inline-start" />
              Import
            </Button>
            <Button type="button" variant="outline" aria-pressed={deleted} disabled={unavailable} onClick={() => setDeleted(!deleted)}>
              Deleted
            </Button>
          </>
        }
      />
      {list.isError ? (
        unavailable ? (
          <ProblemAlert title="Agents are not set up" message="This engine has no agents catalogue. Add an agents-directory row to its plugins file (docs/AGENTS.md), then come back." />
        ) : (
          <ProblemAlert message={messageOf(list.error)} />
        )
      ) : null}
      {remove.isError ? <ProblemAlert message={messageOf(remove.error)} /> : null}
      {list.isPending ? <Spinner className="size-4" /> : null}
      {deleted ? <DeletedAgents onRestored={() => void refresh()} /> : null}
      {list.isSuccess && !deleted ? (
        list.data.length === 0 ? (
          <p className="text-sm text-muted-foreground">No agent yet. Use New agent to write one, or Import to read one from a file.</p>
        ) : shown.length === 0 ? (
          <p className="text-sm text-muted-foreground">No agent matches “{search.trim()}”.</p>
        ) : (
          <ScrollPages items={shown} resetKey={search}>
            {(visible) => (view === "list" ? <AgentsTable agents={visible} act={act} acting={acting} /> : <AgentsGrid agents={visible} act={act} acting={acting} />)}
          </ScrollPages>
        )
      ) : null}
      {dialog.kind === "new" ? <Editor agent={null} start={NEW_DEFINITION} taken={taken} onClose={close} onSaved={saved} /> : null}
      {dialog.kind === "edit" ? <EditorOf agent={dialog.agent} taken={taken} onClose={close} onSaved={saved} /> : null}
      {dialog.kind === "export" ? <ExportDialog agent={dialog.agent} onClose={close} /> : null}
      {dialog.kind === "import" ? <ImportDialog onClose={close} onSaved={saved} /> : null}
    </section>
  );
}
