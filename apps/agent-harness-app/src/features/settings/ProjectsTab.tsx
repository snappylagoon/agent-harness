import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FolderOpenIcon, RefreshCwIcon, Trash2Icon } from "lucide-react";
import { useEffect, useState } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { SettingsAction, SettingsTable } from "@/features/settings/SettingsTable";

import { ProjectSpinner } from "../activity/Spinners";
import { useActiveProjects } from "../activity/useActivity";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { hashParam } from "../../lib/Hash";
import { notifySuccess } from "../../lib/Toast";
import { native } from "../../native/Native";
import { matchesSearch } from "./Collection";
import { CollectionToolbar, useCollectionView } from "./CollectionToolbar";
import { branchLine, KIND_LABEL, NO_PROJECT_STORE, projectsNotConfigured, REPO_KIND_LABEL, type ProjectView, type RepoView } from "./Projects";
import { RemoteList } from "./RepoDetail";
import { ScrollPages } from "./ScrollPages";
import { CollectionCard, CollectionGrid } from "./CollectionGrid";
import { DetailDialog } from "../inspect/DetailDialog";
import { useDetail } from "../inspect/useDetail";


function PathField({ id, label, value, onChange, hint }: { id: string; label: string; value: string; onChange: (value: string) => void; hint: string }) {
  const browse = async (): Promise<void> => {
    const chosen = await native.pickFolder();
    if (typeof chosen === "string") {
      onChange(chosen);
    }
  };
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <div className="flex gap-2">
        <Input id={id} value={value} placeholder={String.raw`C:\Users\you\Documents\project`} autoComplete="off" onChange={(event) => onChange(event.target.value)} />
        {native.canPickFolder() ? (
          <Button type="button" variant="outline" onClick={() => void browse()}>
            <FolderOpenIcon aria-hidden="true" data-icon="inline-start" />
            Browse
          </Button>
        ) : null}
      </div>
      <FieldDescription>{hint}</FieldDescription>
    </Field>
  );
}

export function AddProjectForm({ onAdded }: { onAdded: () => void }) {
  const client = useClient();
  const queries = useQueryClient();
  const [path, setPath] = useState("");
  const add = useMutation({
    mutationFn: () => client.projects.add({ path: path.trim() }),
    onSuccess: async (project) => {
      notifySuccess(`Added the project ${project.name}`);
      setPath("");
      await queries.invalidateQueries({ queryKey: keys.projects.all });
      onAdded();
    },
  });
  return (
    <form
      data-dialog-form=""
      aria-label="Add a project from a folder"
      onSubmit={(event) => {
        event.preventDefault();
        if (path.trim() !== "") {
          add.mutate();
        }
      }}
    >
      <DialogBody>
        <FieldGroup>
          <PathField id="project-folder" label="Project folder" value={path} onChange={setPath} hint="The folder's full path. It is linked as the project's first repo; it stays where it is." />
        </FieldGroup>
        {add.isError ? <div className="mt-3"><ProblemAlert message={messageOf(add.error)} /></div> : null}
      </DialogBody>
      <DialogFooter>
        <Button type="submit" disabled={add.isPending || path.trim() === ""}>
          {add.isPending ? <Spinner className="mr-1 size-3.5" /> : null}
          Add as a project
        </Button>
      </DialogFooter>
    </form>
  );
}

export function NewProjectForm({ onCreated }: { onCreated: (project: { readonly id: string; readonly name: string }) => void }) {
  const client = useClient();
  const queries = useQueryClient();
  const [name, setName] = useState("");
  const [path, setPath] = useState("");
  const create = useMutation({
    mutationFn: () => client.projects.create({ name: name.trim(), ...(path.trim() === "" ? {} : { repos: [path.trim()] }) }),
    onSuccess: async (project) => {
      notifySuccess(`Created the project ${project.name}`);
      await queries.invalidateQueries({ queryKey: keys.projects.all });
      onCreated(project);
    },
  });
  return (
    <form
      data-dialog-form=""
      aria-label="New project"
      onSubmit={(event) => {
        event.preventDefault();
        if (name.trim() !== "") {
          create.mutate();
        }
      }}
    >
      <DialogBody>
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="project-name">Name</FieldLabel>
            <Input id="project-name" value={name} autoComplete="off" onChange={(event) => setName(event.target.value)} />
          </Field>
          <PathField id="project-first-repo" label="First repo (optional)" value={path} onChange={setPath} hint="A folder to link now. More repos can be added after." />
        </FieldGroup>
        {create.isError ? <div className="mt-3"><ProblemAlert message={messageOf(create.error)} /></div> : null}
      </DialogBody>
      <DialogFooter>
        <Button type="submit" disabled={create.isPending || name.trim() === ""}>
          {create.isPending ? <Spinner className="mr-1 size-3.5" /> : null}
          Create project
        </Button>
      </DialogFooter>
    </form>
  );
}

function AddRepoForm({ projectId }: { projectId: string }) {
  const client = useClient();
  const queries = useQueryClient();
  const [path, setPath] = useState("");
  const [name, setName] = useState("");
  const add = useMutation({
    mutationFn: () => client.projects.repos.add({ projectId, path: path.trim(), ...(name.trim() === "" ? {} : { name: name.trim() }) }),
    onSuccess: async () => {
      setPath("");
      setName("");
      await queries.invalidateQueries({ queryKey: keys.projects.all });
    },
  });
  return (
    <form
      aria-label="Add a repo"
      className="mt-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (path.trim() !== "") {
          add.mutate();
        }
      }}
    >
      <FieldGroup>
        <PathField id={`repo-path-${projectId}`} label="Repo folder" value={path} onChange={setPath} hint="The folder's full path. It stays where it is." />
        <Field>
          <FieldLabel htmlFor={`repo-name-${projectId}`}>Name (optional)</FieldLabel>
          <Input id={`repo-name-${projectId}`} value={name} autoComplete="off" onChange={(event) => setName(event.target.value)} />
        </Field>
      </FieldGroup>
      {add.isError ? <div className="mt-3"><ProblemAlert message={messageOf(add.error)} /></div> : null}
      <Button type="submit" size="sm" variant="outline" className="mt-3" disabled={add.isPending || path.trim() === ""}>
        {add.isPending ? <Spinner className="mr-1 size-3.5" /> : null}
        Add repo
      </Button>
    </form>
  );
}

function RepoRow({ repo, busy, onRedetect, onRemove }: { repo: RepoView; busy: boolean; onRedetect: () => void; onRemove: () => void }) {
  const branch = branchLine(repo);
  return (
    <TableRow data-repo={repo.name} data-kind={repo.kind}>
      <TableCell className="align-top whitespace-normal">
        <div className="text-sm font-medium">{repo.name}</div>
        <code className="font-mono text-xs break-all">{repo.path}</code>
      </TableCell>
      <TableCell className="align-top"><Badge variant={repo.kind === "git" ? "secondary" : "outline"}>{REPO_KIND_LABEL[repo.kind]}</Badge></TableCell>
      <TableCell className="align-top text-xs" data-cell="branch">{branch ?? "–"}</TableCell>
      <TableCell className="align-top whitespace-normal text-xs" data-cell="remotes"><RemoteList repo={repo} /></TableCell>
      <TableCell className="text-right align-top whitespace-nowrap">
        <span className="inline-flex items-center gap-1">
          <SettingsAction icon={RefreshCwIcon} label="Redetect" variant="outline" aria-label={`Redetect ${repo.name}`} disabled={busy} onClick={onRedetect} />
          <SettingsAction icon={Trash2Icon} label="Remove" variant="outline" aria-label={`Remove ${repo.name}`} disabled={busy} onClick={onRemove} />
        </span>
      </TableCell>
    </TableRow>
  );
}

export function ProjectRepos({ projectId }: { projectId: string }) {
  const client = useClient();
  const queries = useQueryClient();
  const detail = useQuery({ queryKey: keys.projects.get(projectId), queryFn: () => client.projects.get({ projectId }), retry: false });
  const change = useMutation({
    mutationFn: async (input: { readonly repoId: string; readonly remove: boolean }): Promise<void> => {
      if (input.remove) {
        await client.projects.repos.remove({ projectId, repoId: input.repoId });
      } else {
        await client.projects.repos.redetect({ projectId, repoId: input.repoId });
      }
    },
    onSettled: () => void queries.invalidateQueries({ queryKey: keys.projects.all }),
  });
  return (
    <div className="mt-3 border-t pt-3">
      {detail.isError ? <ProblemAlert message={messageOf(detail.error)} /> : null}
      {change.isError ? <ProblemAlert message={messageOf(change.error)} /> : null}
      {detail.isPending ? <Spinner className="size-4" /> : null}
      {detail.isSuccess ? (
        detail.data.repos.length === 0 ? (
          <p className="text-sm text-muted-foreground">No repo yet.</p>
        ) : (
          <SettingsTable aria-label={`Repos of ${detail.data.name}`} columns={["29%", "5rem", "15%", "auto", "5rem"]} actions minWidth={38}>
            <TableHeader>
              <TableRow>
                <TableHead>Repo</TableHead>
                <TableHead>Kind</TableHead>
                <TableHead>Branch</TableHead>
                <TableHead>Remotes</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {detail.data.repos.map((repo) => (
                <RepoRow key={repo.id} repo={repo} busy={change.isPending} onRedetect={() => change.mutate({ repoId: repo.id, remove: false })} onRemove={() => change.mutate({ repoId: repo.id, remove: true })} />
              ))}
            </TableBody>
          </SettingsTable>
        )
      ) : null}
      <p className="mt-2 text-xs text-muted-foreground">Removing a repo only unlinks it: the project folder and the repo's own folder are never touched.</p>
      <AddRepoForm projectId={projectId} />
    </div>
  );
}

type Show = (project: ProjectView) => void;
type Act = { readonly show: Show; readonly remove: (project: ProjectView) => void; readonly busy: boolean; readonly repoCount: (project: ProjectView) => string };

function NameButton({ project, onShow }: { project: ProjectView; onShow: Show }) {
  return (
    <button type="button" className="min-w-0 text-left text-sm font-medium break-words hover:underline focus-visible:underline focus-visible:outline-none" onClick={() => onShow(project)}>
      {project.name}
    </button>
  );
}

function KindBadge({ project }: { project: ProjectView }) {
  return <Badge variant={project.kind === "coding" ? "secondary" : "outline"}>{KIND_LABEL[project.kind]}</Badge>;
}

function RemoveProjectButton({ project, act }: { project: ProjectView; act: Act }) {
  return (
    <SettingsAction icon={Trash2Icon} label="Remove project" variant="outline" aria-label={`Remove project ${project.name}`} disabled={act.busy} onClick={() => act.remove(project)} />
  );
}

function ProjectsTable({ projects, act }: { projects: readonly ProjectView[]; act: Act }) {
  const active = useActiveProjects();
  return (
    <SettingsTable aria-label="Projects list" columns={["30%", "15%", "auto", "5rem", "5rem"]} actions>
      <TableHeader>
        <TableRow>
          <TableHead>Project</TableHead>
          <TableHead>Kind</TableHead>
          <TableHead>Root path</TableHead>
          <TableHead className="text-right">Repos</TableHead>
          <TableHead className="text-right">Actions</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {projects.map((project) => (
          <TableRow key={project.id} data-project={project.name} data-kind={project.kind} onActivate={() => act.show(project)}>
            <TableCell className="align-top whitespace-normal"><span className="flex items-center gap-2"><NameButton project={project} onShow={act.show} />{active.has(project.id) ? <ProjectSpinner /> : null}</span></TableCell>
            <TableCell className="align-top"><KindBadge project={project} /></TableCell>
            <TableCell className="align-top whitespace-normal"><code className="font-mono text-xs break-all">{project.rootPath}</code></TableCell>
            <TableCell className="text-right tabular-nums" data-cell="repos">{act.repoCount(project)}</TableCell>
            <TableCell className="text-right align-top"><RemoveProjectButton project={project} act={act} /></TableCell>
          </TableRow>
        ))}
      </TableBody>
    </SettingsTable>
  );
}

function ProjectsGrid({ projects, act }: { projects: readonly ProjectView[]; act: Act }) {
  const active = useActiveProjects();
  return (
    <CollectionGrid aria-label="Projects grid">
      {projects.map((project) => (
        <CollectionCard key={project.id} data-project={project.name} data-kind={project.kind} onActivate={() => act.show(project)}>
          <div className="flex items-center justify-between gap-2">
            <span className="flex min-w-0 items-center gap-2">
              <NameButton project={project} onShow={act.show} />
              {active.has(project.id) ? <ProjectSpinner /> : null}
            </span>
            <KindBadge project={project} />
          </div>
          <code className="font-mono text-xs break-all">{project.rootPath}</code>
          <p className="text-sm text-muted-foreground" data-cell="repos">Repos: {act.repoCount(project)}</p>
          <div className="mt-auto flex justify-end"><RemoveProjectButton project={project} act={act} /></div>
        </CollectionCard>
      ))}
    </CollectionGrid>
  );
}

export function ProjectsTab() {
  const client = useClient();
  const queries = useQueryClient();
  const [search, setSearch] = useState("");
  const [view, setView] = useCollectionView("projects");
  const [creating, setCreating] = useState(false);
  const [adding, setAdding] = useState(false);
  const detail = useDetail<ProjectView>();
  const list = useQuery({ queryKey: keys.projects.list, queryFn: async () => (await client.projects.list({})).items, retry: false });
  const summaries = useQuery({ queryKey: keys.projects.summaries, queryFn: async () => (await client.projects.summaries({})).items, retry: false });
  const refresh = (): Promise<void> => queries.invalidateQueries({ queryKey: keys.projects.all });
  const remove = useMutation({
    mutationFn: (project: ProjectView) => client.projects.remove({ projectId: project.id }),
    onSettled: () => void refresh(),
  });
  const wanted = hashParam("project");
  const [wantedShown, setWantedShown] = useState(false);
  useEffect(() => {
    const found = wanted === null || wantedShown ? undefined : list.data?.find((project) => project.id === wanted);
    if (found !== undefined) {
      setWantedShown(true);
      detail.show(found);
    }
  }, [wanted, wantedShown, list.data, detail.show]);
  const act: Act = {
    show: detail.show,
    remove: (project) => remove.mutate(project),
    busy: remove.isPending,
    repoCount: (project) => String(summaries.data?.find((item) => item.projectId === project.id)?.repos.length ?? "–"),
  };
  const unavailable = list.isError && projectsNotConfigured(list.error);
  const all = list.data ?? [];
  const shown = all.filter((project) => matchesSearch(search, project.name, project.slug, project.rootPath));
  return (
    <section aria-label="Projects">
      <CollectionToolbar
        noun="projects"
        search={search}
        onSearch={setSearch}
        view={view}
        onView={setView}
        newLabel="New project"
        onNew={() => setCreating(true)}
        newDisabled={unavailable}
        newHint="This engine keeps no projects"
        onRefresh={() => void refresh()}
        refreshing={list.isFetching}
      />
      <div className="mb-3">
        <Button type="button" size="sm" variant="outline" disabled={unavailable} onClick={() => setAdding(true)}>
          Project from a folder
        </Button>
      </div>
      {list.isError ? (
        unavailable ? (
          <ProblemAlert title="Projects are not set up" message={NO_PROJECT_STORE} />
        ) : (
          <ProblemAlert message={messageOf(list.error)} />
        )
      ) : null}
      {remove.isError ? <ProblemAlert message={messageOf(remove.error)} /> : null}
      {list.isPending ? <Spinner className="size-4" /> : null}
      {list.isSuccess ? (
        all.length === 0 ? (
          <p className="text-sm text-muted-foreground">No project yet. A project keeps one or many repos together. Use New project to make one.</p>
        ) : shown.length === 0 ? (
          <p className="text-sm text-muted-foreground">No project matches.</p>
        ) : (
          <ScrollPages items={shown} resetKey={search}>
            {(visible) => (view === "list" ? <ProjectsTable projects={visible} act={act} /> : <ProjectsGrid projects={visible} act={act} />)}
          </ScrollPages>
        )
      ) : null}
      <DetailDialog
        open={detail.shown !== null}
        onOpenChange={(open) => (open ? undefined : detail.hide())}
        title={detail.shown?.name ?? ""}
        badges={detail.shown === null ? undefined : <KindBadge project={detail.shown} />}
        fields={detail.shown === null ? [] : [
          { label: "Name", value: detail.shown.name },
          { label: "Slug", value: detail.shown.slug, mono: true, copy: true },
          { label: "Kind", value: KIND_LABEL[detail.shown.kind] },
          { label: "Root path", value: detail.shown.rootPath, mono: true, copy: true, wide: true },
          { label: "Repos", value: <ProjectRepos projectId={detail.shown.id} />, wide: true },
        ]}
        actions={detail.shown === null ? undefined : <RemoveProjectButton project={detail.shown} act={{ ...act, remove: (project) => { detail.hide(); act.remove(project); } }} />}
      />
      <Dialog open={creating} onOpenChange={setCreating}>
        <DialogContent scrollable className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>New project</DialogTitle>
            <DialogDescription>A project has a folder of its own and keeps one or many repos. Linked folders stay where they are.</DialogDescription>
          </DialogHeader>
          <NewProjectForm onCreated={() => setCreating(false)} />
        </DialogContent>
      </Dialog>
      <Dialog open={adding} onOpenChange={setAdding}>
        <DialogContent scrollable className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Add a project from a folder</DialogTitle>
            <DialogDescription>The project is named after the folder, which is linked as its first repo.</DialogDescription>
          </DialogHeader>
          <AddProjectForm onAdded={() => setAdding(false)} />
        </DialogContent>
      </Dialog>
    </section>
  );
}
