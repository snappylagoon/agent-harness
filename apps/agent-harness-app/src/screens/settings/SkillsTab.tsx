import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { WireErrorCode, isAgentError } from "@agent-harness/client-sdk";
import { useRef, useState } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { inspect } from "../../features/inspect/Inspect";
import { SkillIcon } from "@/features/kinds/KindIcons";
import { InspectLink } from "../../features/inspect/InspectLink";
import { ImportDialog } from "../../features/settings/AgentsTab";
import { matchesSearch } from "../../features/settings/Collection";
import { ArchiveProblem, folderNameOf, isZipName, readFolder, zipFolder } from "../../features/settings/SkillArchive";
import { CollectionCard, CollectionGrid } from "../../features/settings/CollectionGrid";
import { CollectionToolbar, useCollectionView } from "../../features/settings/CollectionToolbar";
import { HistoryDialog } from "../../features/settings/HistoryDialog";
import { scopeBadge, skillLinkLabels } from "../../features/settings/ScriptBadges";
import { WARNING_CLASS, brokenBadge } from "../../features/settings/SkillReferences";
import { ScrollPages } from "../../features/settings/ScrollPages";
import { SkillExportDialog } from "../../features/settings/SkillExport";
import { ADD_KIND, SCOPE_LABEL, copyNameOf, groupSkills, looksLikeSource, skillMdOf, trustLines } from "../../features/settings/Skills";
import { originLabel } from "../../features/chat/AgentPicker";
import type { AddKind, Contents, InstallScope, MarketplaceState, SkillRow } from "../../features/settings/Skills";
import { ESTIMATE_NOTE, alwaysInContext, skillTokensTitle, skillTotals, tokensLabel } from "../../features/tokens/Tokens";
import { messageOf } from "../../lib/Errors";
import { notifyError, notifySuccess } from "../../lib/Toast";

// The Skills tab of the settings (docs/MARKETPLACE.md, "The app"): what skills are in use, and where more come from: a marketplace, a plugin of one, or a
// repository of skills (a GitHub repository or any git URL). Whatever brings in code is shown first (what it ships, what could run) and kept only once the
// person trusts it; the engine refuses it otherwise. The tab is for an operator: it is not there for a token that may not administer the host.

type Entry = { readonly kind: "marketplace" | "plugin" | "skills"; readonly ref: string; readonly scope?: InstallScope };

/** What the person is asked to trust: the action, what it is, and what it ships. */
type Trust = { readonly action: "add" | "update"; readonly entry: Entry; readonly title: string; readonly source: string | null; readonly commit: string | null; readonly contents: Contents; readonly skillNames: readonly string[] };

type Removal = { readonly entry: Entry; readonly title: string; readonly body: string };

/** The `contents` a `marketplace_needs_trust` refusal carries, when it carries them. */
function contentsOfRefusal(error: unknown): { source: string | null; commit: string | null; contents: Contents } | null {
  if (!isAgentError(error) || error.code !== WireErrorCode.MarketplaceNeedsTrust) {
    return null;
  }
  const details = error.details as { source?: string | null; commit?: string | null; contents?: Contents } | null;
  return details?.contents === undefined ? null : { source: details.source ?? null, commit: details.commit ?? null, contents: details.contents };
}

const Heading = ({ children }: { children: string }) => <h3 className="mb-3 text-base font-medium">{children}</h3>;

function Row({ children }: { children: React.ReactNode }) {
  return <li className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b py-2 last:border-b-0">{children}</li>;
}

type ListedSkill = SkillRow & { readonly group: string };

/** The warning next to a skill's name when some reference of it is not usable: the broken count. */
function BrokenBadge({ count }: { count: number }) {
  const badge = brokenBadge(count);
  return badge === null ? null : <Badge variant="outline" className={`shrink-0 ${WARNING_CLASS}`} title={badge.title} aria-label={badge.title} data-slot="broken-references">{badge.label}</Badge>;
}

/** What a skill costs in context, as an estimate: its listing (and its body when it loads inline); the tooltip has the instructions and the files. */
function SkillTokens({ skill }: { skill: SkillRow }) {
  return skill.tokens === undefined ? null : (
    <span className="whitespace-nowrap text-xs tabular-nums text-muted-foreground" title={skillTokensTitle(skill)} data-slot="skill-tokens">{tokensLabel(alwaysInContext(skill))}</span>
  );
}

/** The skills in use added up: always in context, and what loading every instruction and file would add. */
function SkillTotals({ skills }: { skills: readonly SkillRow[] }) {
  const total = skillTotals(skills);
  return (
    <p className="mb-3 text-xs text-muted-foreground" title={ESTIMATE_NOTE} data-slot="skill-totals">
      In context now: <span className="tabular-nums">{tokensLabel(total.always)}</span> for {skills.length} {skills.length === 1 ? "skill" : "skills"}. Loading every instruction and file would add <span className="tabular-nums">{tokensLabel(total.onDemand)}</span>. These counts are estimates.
    </p>
  );
}

/** The scope badge of a skill that has linked script tools, and the tools it is linked to. */
function ScriptLink({ skill }: { skill: ListedSkill }) {
  const scope = scopeBadge(skill.scope);
  const tools = skillLinkLabels(skill);
  return scope === null && tools.length === 0 ? null : (
    <span className="flex flex-wrap items-center gap-1 text-xs" data-slot="linked-tools">
      {scope === null ? null : <Badge variant={scope.variant} title={scope.title} data-slot="script-scope">{scope.label}</Badge>}
      {tools.length === 0 ? null : "Linked tools:"}
      {tools.map((tool) => (
        <InspectLink key={tool} target={{ kind: "tool", name: tool }} what={tool}><code className="font-mono">{tool}</code></InspectLink>
      ))}
    </span>
  );
}

/** A skill the person owns has a history; any other is read-only and can be copied into the person's own skills. */
function SkillExtras({ skill, taken, onHistory }: { skill: ListedSkill; taken: readonly string[]; onHistory: (name: string) => void }) {
  const client = useClient();
  const queries = useQueryClient();
  const copy = useMutation({
    mutationFn: async () => {
      const { skill: full } = await client.skills.get({ name: skill.name });
      const name = copyNameOf(skill.name, taken);
      await client.skills.put({ name, skillMd: skillMdOf(name, full.description, full.body), files: {} });
      return name;
    },
    onSuccess: async (name) => {
      notifySuccess(`Copied to your skills as ${name}.`);
      await queries.invalidateQueries({ queryKey: keys.commands.skills });
    },
    onError: (error) => notifyError(messageOf(error)),
  });
  return skill.editable ? (
    <Button type="button" variant="ghost" size="sm" aria-label={`History of ${skill.name}`} onClick={() => onHistory(skill.name)}>History</Button>
  ) : (
    <Button type="button" variant="ghost" size="sm" aria-label={`Copy ${skill.name} to my skills`} disabled={copy.isPending} onClick={() => copy.mutate()}>Copy to my skills</Button>
  );
}

/** The skills in use, as a table or a grid, filtered by what is typed: <search> <list or grid> <add skills> above them. */
function SkillsCollection({ onAdd, canAdd }: { onAdd: () => void; canAdd: boolean }) {
  const client = useClient();
  const queries = useQueryClient();
  const skills = useQuery({ queryKey: keys.commands.skills, queryFn: async () => (await client.skills.list({})).items });
  const [search, setSearch] = useState("");
  const [view, setView] = useCollectionView("skills");
  const [exporting, setExporting] = useState<string | null>(null);
  const [history, setHistory] = useState<string | null>(null);
  const all = groupSkills(skills.data ?? []).flatMap(({ group, skills: rows }) => rows.map((skill) => ({ ...skill, group })));
  const taken = all.map((skill) => skill.name);
  const shown = all.filter((skill) => matchesSearch(search, skill.name, skill.description, skill.group));
  return (
    <section aria-label="Skills in use">
      <CollectionToolbar noun="skills" search={search} onSearch={setSearch} view={view} onView={setView} newLabel="Add skills" onNew={onAdd} newDisabled={!canAdd} newHint="Adding skills from here is not set up" onRefresh={() => void Promise.all([queries.invalidateQueries({ queryKey: keys.commands.skills }), queries.invalidateQueries({ queryKey: keys.marketplace.all })])} refreshing={skills.isFetching} />
      {skills.isError ? <ProblemAlert message={messageOf(skills.error)} /> : null}
      {skills.data === undefined ? null : all.length === 0 ? (
        <p className="text-sm text-muted-foreground">No skill is mounted. Use Add skills to add a marketplace or a skill repository.</p>
      ) : shown.length === 0 ? (
        <p className="text-sm text-muted-foreground">No skill matches “{search.trim()}”.</p>
      ) : (
        <>
        <SkillTotals skills={all} />
        <ScrollPages items={shown} resetKey={search}>
          {(visible) =>
            view === "list" ? (
        <Table aria-label="Skills list">
          <TableHeader>
            <TableRow>
              <TableHead>Skill</TableHead>
              <TableHead>From</TableHead>
              <TableHead>Description</TableHead>
              <TableHead className="text-right">Tokens</TableHead>
              <TableHead><span className="sr-only">Actions</span></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {visible.map((skill) => (
              <TableRow key={skill.name} data-skill={skill.name} onActivate={() => inspect({ kind: "skill", name: skill.name })}>
                <TableCell className="align-top"><span className="flex items-center gap-1.5"><SkillIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" /><InspectLink target={{ kind: "skill", name: skill.name }} what={skill.name}><code className="font-mono text-xs">{skill.name}</code></InspectLink><BrokenBadge count={skill.brokenCount} /></span></TableCell>
                <TableCell className="align-top"><span className="flex items-center gap-1"><Badge variant="outline">{skill.group}</Badge><Badge variant="secondary">{originLabel(skill.origin)}</Badge></span></TableCell>
                <TableCell className="align-top whitespace-normal text-muted-foreground">{skill.description}<ScriptLink skill={skill} /></TableCell>
                <TableCell className="align-top text-right"><SkillTokens skill={skill} /></TableCell>
                <TableCell className="align-top"><span className="flex items-center gap-1"><Button type="button" variant="ghost" size="sm" aria-label={`Export ${skill.name}`} onClick={() => setExporting(skill.name)}>Export</Button><SkillExtras skill={skill} taken={taken} onHistory={setHistory} /></span></TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
            ) : (
        <CollectionGrid minRem={16} aria-label="Skills grid">
          {visible.map((skill) => (
            <CollectionCard key={skill.name} data-skill={skill.name} onActivate={() => inspect({ kind: "skill", name: skill.name })}>
              <span className="flex items-center gap-1.5"><SkillIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" /><InspectLink target={{ kind: "skill", name: skill.name }} what={skill.name}><code className="font-mono text-xs font-medium break-all">{skill.name}</code></InspectLink><BrokenBadge count={skill.brokenCount} /></span>
              <span className="flex items-center gap-1"><Badge variant="outline" className="w-fit">{skill.group}</Badge><Badge variant="secondary" className="w-fit">{originLabel(skill.origin)}</Badge></span>
              <p className="text-sm text-muted-foreground">{skill.description}</p>
              <SkillTokens skill={skill} />
              <ScriptLink skill={skill} />
              <div className="flex items-center gap-1"><Button type="button" variant="ghost" size="sm" className="w-fit" aria-label={`Export ${skill.name}`} onClick={() => setExporting(skill.name)}>Export</Button><SkillExtras skill={skill} taken={taken} onHistory={setHistory} /></div>
            </CollectionCard>
          ))}
        </CollectionGrid>
            )
          }
        </ScrollPages>
        </>
      )}
      {history === null ? null : <HistoryDialog kind="skill" documentKey={history} title={`History of ${history}`} invalidate={[keys.commands.skills]} onClose={() => setHistory(null)} />}
      {exporting === null ? null : <SkillExportDialog name={exporting} onClose={() => setExporting(null)} />}
    </section>
  );
}

export function SkillsTab() {
  const client = useClient();
  const queries = useQueryClient();
  const state = useQuery({ queryKey: keys.marketplace.state, queryFn: () => client.marketplace.list({}), retry: false });
  const [kind, setKind] = useState<AddKind>("marketplace");
  const [source, setSource] = useState("");
  const [trust, setTrust] = useState<Trust | null>(null);
  const [scope, setScope] = useState<InstallScope>("user");
  const [removal, setRemoval] = useState<Removal | null>(null);
  const [managing, setManaging] = useState(false);
  /** The text of a single `.agent.yaml` chosen here (empty: none): it is an agent, not a skill, so it goes to the agents import. */
  const [agentFile, setAgentFile] = useState("");
  const changed = (): void => {
    void queries.invalidateQueries({ queryKey: keys.marketplace.all });
    void queries.invalidateQueries({ queryKey: ["commands"] });
  };

  /** One mutation for every call that changes something: a refusal to trust opens the question, any other failure is a toast. */
  const act = useMutation({
    mutationFn: async (call: { readonly action: "add" | "update" | "remove" | "enable"; readonly entry: Entry; readonly trusted?: boolean; readonly enabled?: boolean; readonly title?: string }) => {
      const { entry } = call;
      const params = { kind: entry.kind, ref: entry.ref, ...(entry.scope === undefined ? {} : { scope: entry.scope }) };
      switch (call.action) {
        case "add":
          return client.marketplace.add({ ...params, trusted: call.trusted === true });
        case "update":
          return client.marketplace.update({ ...params, trusted: call.trusted === true });
        case "remove":
          return client.marketplace.remove(params);
        case "enable":
          return client.marketplace.setEnabled({ ref: entry.ref, enabled: call.enabled === true, ...(entry.scope === undefined ? {} : { scope: entry.scope }) });
      }
    },
    onSuccess: (done) => {
      setTrust(null);
      setRemoval(null);
      if (done.kind === "marketplace" && done.changed) {
        setSource("");
      }
      notifySuccess(done.message);
      changed();
    },
    onError: (error, call) => {
      const refusal = contentsOfRefusal(error);
      if (refusal !== null && (call.action === "add" || call.action === "update") && call.trusted !== true) {
        setTrust({ action: call.action, entry: call.entry, title: call.title ?? call.entry.ref, source: refusal.source, commit: refusal.commit, contents: refusal.contents, skillNames: [] });
        return;
      }
      setTrust(null);
      setRemoval(null);
      notifyError(error);
    },
  });

  /** What adding a plugin or a skill repository asks first: the engine's own inspection, in a question the person answers. */
  const inspect = useMutation({
    mutationFn: (entry: Entry & { readonly kind: "plugin" | "skills" }) => client.marketplace.inspect({ kind: entry.kind, ref: entry.ref }),
    onSuccess: (found, entry) =>
      setTrust({ action: "add", entry, title: entry.kind === "skills" ? `Import ${found.name}` : `Install ${found.name}`, source: found.source, commit: found.commit, contents: found.contents, skillNames: found.skillNames }),
    onError: (error) => void notifyError(error),
  });

  /** A zip, or a folder zipped here, goes up to the engine; what comes back is a source the review below reads like any other. */
  const upload = useMutation({
    mutationFn: (chosen: { readonly name: string; readonly data: Blob | Uint8Array }) => client.marketplace.upload({ name: chosen.name }, chosen.data, { contentType: "application/zip" }),
    onSuccess: (kept) => inspect.mutate({ kind: "skills", ref: kept.ref }),
    onError: (error) => void notifyError(error),
  });
  const zipInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const chooseZip = (file: File | undefined): void => {
    if (file === undefined) {
      return;
    }
    if (/.agent.ya?ml$/i.test(file.name)) {
      void file.text().then(setAgentFile, notifyError);
      return;
    }
    if (!isZipName(file.name)) {
      void notifyError(new ArchiveProblem("Choose a file that ends in .zip, or an agent file (.agent.yaml)."));
      return;
    }
    upload.mutate({ name: file.name, data: file });
  };
  const chooseFolder = async (files: readonly File[]): Promise<void> => {
    if (files.length === 0) {
      return;
    }
    try {
      const folder = await readFolder(files);
      upload.mutate({ name: `${folderNameOf(folder.map((file) => file.path))}.zip`, data: zipFolder(folder) });
    } catch (error) {
      void notifyError(error);
    }
  };

  if (state.isPending) {
    return <Spinner className="size-4" />;
  }
  if (state.isError) {
    const unconfigured = isAgentError(state.error) && state.error.code === WireErrorCode.MarketplaceNotConfigured;
    return (
      <div className="flex flex-col gap-6">
        {unconfigured ? (
          <Alert>
            <AlertTitle>Adding skills from here is not set up</AlertTitle>
            <AlertDescription>This engine has no marketplace. Add the marketplace and bundles rows to its plugins file (docs/MARKETPLACE.md) and restart it.</AlertDescription>
          </Alert>
        ) : (
          <ProblemAlert message={messageOf(state.error)} />
        )}
        <SkillsCollection onAdd={() => undefined} canAdd={false} />
      </div>
    );
  }

  const listed: MarketplaceState = state.data;
  const busy = act.isPending || inspect.isPending || upload.isPending;
  const addKind = ADD_KIND.find((one) => one.value === kind)!;
  const submit = (): void => {
    const ref = source.trim();
    if (kind === "marketplace") {
      act.mutate({ action: "add", entry: { kind: "marketplace", ref } });
    } else {
      inspect.mutate({ kind: "skills", ref });
    }
  };
  const confirmTrust = (): void => {
    if (trust !== null) {
      act.mutate({ action: trust.action, entry: { ...trust.entry, ...(trust.entry.kind === "plugin" ? { scope } : {}) }, trusted: true });
    }
  };

  return (
    <div className="flex flex-col gap-8">
      <SkillsCollection onAdd={() => setManaging(true)} canAdd />

      <Dialog open={managing} onOpenChange={setManaging}>
        <DialogContent className="flex max-h-[85vh] flex-col overflow-hidden sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>Add and manage skills</DialogTitle>
            <DialogDescription>Add a marketplace or a skill repository, install a plugin, and keep what is installed up to date. Nothing that brings in code is kept until you trust it.</DialogDescription>
          </DialogHeader>
          <div className="flex min-h-0 flex-1 flex-col gap-8 overflow-y-auto" data-slot="manage-skills-body">
      <section aria-label="Add skills">
        <Heading>Add skills</Heading>
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (looksLikeSource(source)) {
              submit();
            }
          }}
        >
          <FieldGroup>
            <Field>
              <FieldLabel>What to add</FieldLabel>
              <Select items={Object.fromEntries(ADD_KIND.map((one) => [one.value, one.label]))} value={kind} onValueChange={(value) => setKind(value as AddKind)}>
                <SelectTrigger aria-label="What to add" className="w-full max-w-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {ADD_KIND.map((one) => (
                    <SelectItem key={one.value} value={one.value}>{one.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FieldDescription>{addKind.help}</FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="skills-source">Source</FieldLabel>
              <div className="flex items-center gap-2">
                <Input id="skills-source" className="max-w-md" placeholder="owner/repo, a git URL, or a path to a folder or .zip" value={source} onChange={(event) => setSource(event.target.value)} />
                <Button type="submit" disabled={!looksLikeSource(source) || busy}>{kind === "marketplace" ? "Add marketplace" : "Review and import"}</Button>
                {busy ? <Spinner className="size-4" /> : null}
              </div>
              {kind === "skills" ? (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <span className="text-sm text-muted-foreground">Or choose one from this computer:</span>
                  <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => zipInput.current?.click()}>A zip file…</Button>
                  <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => folderInput.current?.click()}>A folder…</Button>
                  <input
                    ref={zipInput}
                    type="file"
                    accept=".zip,application/zip,.agent.yaml,.agent.yml"
                    className="sr-only"
                    tabIndex={-1}
                    aria-label="Zip file of skills"
                    onChange={(event) => {
                      const file = event.target.files?.[0];
                      event.target.value = "";
                      chooseZip(file);
                    }}
                  />
                  <input
                    ref={folderInput}
                    type="file"
                    multiple
                    className="sr-only"
                    tabIndex={-1}
                    aria-label="Folder of skills"
                    {...({ webkitdirectory: "" } as object)}
                    onChange={(event) => {
                      const files = Array.from(event.target.files ?? []);
                      event.target.value = "";
                      void chooseFolder(files);
                    }}
                  />
                </div>
              ) : null}
            </Field>
          </FieldGroup>
        </form>
      </section>

      <section aria-label="Marketplaces">
        <Heading>Marketplaces</Heading>
        {listed.marketplaces.length === 0 ? (
          <p className="text-sm text-muted-foreground">No marketplace is added.</p>
        ) : (
          <ul className="text-sm">
            {listed.marketplaces.map((one) => (
              <Row key={one.name}>
                <strong>{one.name}</strong>
                <span className="text-muted-foreground">{one.plugins} {one.plugins === 1 ? "plugin" : "plugins"}, {one.source}</span>
                <span className="ml-auto flex gap-2">
                  {one.kind === "git" ? <Button type="button" size="sm" variant="outline" aria-label={`Update ${one.name}`} disabled={busy} onClick={() => act.mutate({ action: "update", entry: { kind: "marketplace", ref: one.name } })}>Update</Button> : null}
                  <Button type="button" size="sm" variant="outline" aria-label={`Remove ${one.name}`} disabled={busy} onClick={() => setRemoval({ entry: { kind: "marketplace", ref: one.name }, title: `Remove the marketplace ${one.name}?`, body: "Plugins already installed from it must be uninstalled first." })}>Remove</Button>
                </span>
              </Row>
            ))}
          </ul>
        )}
      </section>

      {listed.marketplaces.length === 0 ? null : (
        <section aria-label="Plugins">
          <Heading>Plugins</Heading>
          {listed.plugins.length === 0 ? (
            <p className="text-sm text-muted-foreground">The marketplaces list no plugin.</p>
          ) : (
            <ul className="text-sm">
              {listed.plugins.map((one) => {
                const spec = `${one.plugin}@${one.marketplace}`;
                return (
                  <Row key={spec}>
                    <strong>{one.plugin}</strong>
                    <span className="text-muted-foreground">{one.marketplace}{one.version === null ? "" : ` ${one.version}`}{one.description === "" ? "" : `: ${one.description}`}</span>
                    {one.installed.map((where) => (
                      <Badge key={where} variant="secondary">Installed ({where})</Badge>
                    ))}
                    {one.installed.length > 0 ? null : (
                      <Button type="button" size="sm" className="ml-auto" aria-label={`Install ${spec}`} disabled={busy} onClick={() => inspect.mutate({ kind: "plugin", ref: spec })}>Install</Button>
                    )}
                  </Row>
                );
              })}
            </ul>
          )}
        </section>
      )}

      {listed.installed.length === 0 ? null : (
        <section aria-label="Installed plugins">
          <Heading>Installed plugins</Heading>
          <ul className="text-sm">
            {listed.installed.map((one) => (
              <Row key={`${one.spec}/${one.scope}`}>
                <Switch aria-label={`Use ${one.spec} (${one.scope})`} checked={one.enabled} disabled={busy} onCheckedChange={(enabled) => act.mutate({ action: "enable", entry: { kind: "plugin", ref: one.spec, scope: one.scope }, enabled })} />
                <strong>{one.spec}</strong>
                <span className="text-muted-foreground">{one.version}</span>
                <Badge variant="outline">{one.scope}</Badge>
                {one.present ? null : <Badge variant="destructive">Not on this machine</Badge>}
                <span className="ml-auto flex gap-2">
                  <Button type="button" size="sm" variant="outline" aria-label={`Update ${one.spec}`} disabled={busy} onClick={() => act.mutate({ action: "update", entry: { kind: "plugin", ref: one.spec, scope: one.scope }, title: `Update ${one.spec}` })}>Update</Button>
                  <Button type="button" size="sm" variant="outline" aria-label={`Uninstall ${one.spec}`} disabled={busy} onClick={() => setRemoval({ entry: { kind: "plugin", ref: one.spec, scope: one.scope }, title: `Uninstall ${one.spec}?`, body: "Its skills and commands stop loading." })}>Uninstall</Button>
                </span>
              </Row>
            ))}
          </ul>
        </section>
      )}

      {listed.imports.length === 0 ? null : (
        <section aria-label="Skill repositories">
          <Heading>Skill repositories</Heading>
          <ul className="text-sm">
            {listed.imports.map((one) => (
              <Row key={one.name}>
                <strong>{one.name}</strong>
                <span className="text-muted-foreground">{one.skills} {one.skills === 1 ? "skill" : "skills"}, {one.source}</span>
                <span className="ml-auto flex gap-2">
                  <Button type="button" size="sm" variant="outline" aria-label={`Update ${one.name}`} disabled={busy} onClick={() => act.mutate({ action: "update", entry: { kind: "skills", ref: one.name }, title: `Update ${one.name}` })}>Update</Button>
                  <Button type="button" size="sm" variant="outline" aria-label={`Remove ${one.name}`} disabled={busy} onClick={() => setRemoval({ entry: { kind: "skills", ref: one.name }, title: `Remove ${one.name}?`, body: "Its skills stop loading and the cloned copy is deleted." })}>Remove</Button>
                </span>
              </Row>
            ))}
          </ul>
        </section>
      )}

          </div>
        </DialogContent>
      </Dialog>

      {agentFile === "" ? null : <ImportDialog initial={agentFile} onClose={() => setAgentFile("")} onSaved={() => setAgentFile("")} />}

      <AlertDialog open={trust !== null} onOpenChange={(open) => (open ? undefined : setTrust(null))}>
        <AlertDialogContent>
          {trust === null ? null : (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle>{trust.title}</AlertDialogTitle>
                <AlertDialogDescription>
                  Skills and commands are instructions the model follows, and a skill can tell it to run the scripts it ships. Only trust what you know.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <div className="flex flex-col gap-2 text-sm" aria-label="What it ships">
                {trust.source === null ? null : <p>From <code className="font-mono text-xs">{trust.source}</code>{trust.commit === null ? "" : ` at ${trust.commit.slice(0, 12)}`}.</p>}
                {trustLines(trust.contents).map((line) => (
                  <p key={line}>{line}</p>
                ))}
                {trust.skillNames.length === 0 ? null : <p className="text-muted-foreground">Skills: {trust.skillNames.join(", ")}.</p>}
                {trust.contents.agents.filter((agent) => agent.instructions !== "").map((agent) => (
                  <p key={agent.name} className="whitespace-pre-wrap text-muted-foreground" aria-label={`Instructions of ${agent.name}`}>
                    {agent.name} will be told: {agent.instructions}
                  </p>
                ))}
              </div>
              {trust.entry.kind === "plugin" && trust.action === "add" && listed.scopes.length > 1 ? (
                <Field>
                  <FieldLabel>Install for</FieldLabel>
                  <Select items={SCOPE_LABEL} value={scope} onValueChange={(value) => setScope(value as InstallScope)}>
                    <SelectTrigger aria-label="Install for" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {listed.scopes.map((one) => (
                        <SelectItem key={one} value={one}>{SCOPE_LABEL[one]}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              ) : null}
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <Button type="button" disabled={act.isPending} onClick={confirmTrust}>I trust it: {trust.action === "update" ? "update" : trust.entry.kind === "skills" ? "import" : "install"}</Button>
              </AlertDialogFooter>
            </>
          )}
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={removal !== null} onOpenChange={(open) => (open ? undefined : setRemoval(null))}>
        <AlertDialogContent>
          {removal === null ? null : (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle>{removal.title}</AlertDialogTitle>
                <AlertDialogDescription>{removal.body}</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Keep it</AlertDialogCancel>
                <Button type="button" variant="destructive" disabled={act.isPending} onClick={() => act.mutate({ action: "remove", entry: removal.entry })}>Remove</Button>
              </AlertDialogFooter>
            </>
          )}
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
