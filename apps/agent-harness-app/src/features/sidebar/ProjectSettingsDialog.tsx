import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { notifySuccess } from "../../lib/Toast";
import { navigate } from "../../router/Router";
import { SettingsCategory, SettingsFact, SettingsGroup, SettingsRow } from "../settings/Group";
import { GRANTABLE_ROLES, KIND_LABEL, ROLE_LABEL, type ProjectDetailView, type ProjectKind, type ProjectRole } from "../settings/Projects";
import { ProjectRepos } from "../settings/ProjectsTab";
import { SETTINGS_PATH } from "../settings/SettingsNav";
import { useLast } from "../sessions/SessionDialogs";

// The settings of one project, in a modal opened by the Settings button of the sidebar's project selector row (docs/APP.md, "Sidebar"). The same
// grouped rows as the session settings dialog (`SettingsCategory`, `SettingsGroup`, `SettingsRow`), over what the engine offers for a project today:
// its name and kind (`projects.update`), its folder, its repos (`projects.repos.*`) and its people (`projects.people.*`). Nothing else is stored.

/** The kind select's value that gives the pin up, so the kind follows the repos again. */
const FOLLOW_REPOS = "auto";
const KIND_CHOICES = Object.keys(KIND_LABEL) as ProjectKind[];

function GeneralSection({ project }: { project: ProjectDetailView }) {
  const client = useClient();
  const queries = useQueryClient();
  const [name, setName] = useState(project.name);
  const [kind, setKind] = useState<string>(project.kind);
  const changed = name.trim() !== project.name || kind !== project.kind;
  const save = useMutation({
    mutationFn: () =>
      client.projects.update({
        projectId: project.id,
        expectedUpdatedAt: project.updatedAt,
        ...(name.trim() === project.name ? {} : { name: name.trim() }),
        ...(kind === project.kind ? {} : { kind: kind === FOLLOW_REPOS ? null : (kind as ProjectKind) }),
      }),
    onSuccess: async () => {
      await queries.invalidateQueries({ queryKey: keys.projects.all });
      notifySuccess("Project settings saved");
    },
  });
  return (
    <form
      id="project-settings-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (changed && name.trim() !== "" && !save.isPending) {
          save.mutate();
        }
      }}
    >
      <SettingsCategory title="General" description="The name and the kind. The folder name stays when the project is renamed.">
        <SettingsGroup>
          <SettingsRow label="Name" htmlFor="project-settings-name">
            <Input id="project-settings-name" className="w-56" autoComplete="off" value={name} onChange={(event) => setName(event.target.value)} />
          </SettingsRow>
          <SettingsRow label="Kind" htmlFor="project-settings-kind" description="Coding when a repo is a git working tree. Pick one to pin it, or let it follow the repos.">
            <NativeSelect id="project-settings-kind" value={kind} onChange={(event) => setKind(event.target.value)}>
              {KIND_CHOICES.map((choice) => (
                <NativeSelectOption key={choice} value={choice}>
                  {KIND_LABEL[choice]}
                </NativeSelectOption>
              ))}
              <NativeSelectOption value={FOLLOW_REPOS}>Follow the repos</NativeSelectOption>
            </NativeSelect>
          </SettingsRow>
          <SettingsFact label="Folder">
            <code className="font-mono text-xs break-all">{project.rootPath}</code>
          </SettingsFact>
        </SettingsGroup>
      </SettingsCategory>
      {save.isError ? <div className="mt-3"><ProblemAlert message={messageOf(save.error)} /></div> : null}
      <Button type="submit" size="sm" className="mt-3" disabled={!changed || name.trim() === "" || save.isPending}>
        Save changes
      </Button>
    </form>
  );
}

function PeopleSection({ projectId }: { projectId: string }) {
  const client = useClient();
  const queries = useQueryClient();
  const [person, setPerson] = useState("");
  const [role, setRole] = useState<ProjectRole>("viewer");
  const people = useQuery({ queryKey: keys.projects.people(projectId), queryFn: async () => (await client.projects.people.list({ projectId })).items, retry: false });
  const refresh = (): Promise<void> => queries.invalidateQueries({ queryKey: keys.projects.people(projectId) });
  const add = useMutation({
    mutationFn: () => client.projects.people.add({ projectId, person: person.trim(), role }),
    onSuccess: async () => {
      setPerson("");
      await refresh();
    },
  });
  const remove = useMutation({ mutationFn: (who: string) => client.projects.people.remove({ projectId, person: who }), onSettled: () => void refresh() });
  return (
    <SettingsCategory title="People" description="Who else may use this project. The owner is implicit and is not listed.">
      <SettingsGroup>
        {people.isError ? <div className="px-4 py-3"><ProblemAlert message={messageOf(people.error)} /></div> : null}
        {people.isSuccess && people.data.length === 0 ? <p className="px-4 py-3 text-sm text-muted-foreground">Nobody else has a role on this project.</p> : null}
        {(people.data ?? []).map((one) => (
          <SettingsRow key={one.person} label={one.person}>
            <Badge variant="secondary">{ROLE_LABEL[one.role]}</Badge>
            <Button type="button" size="sm" variant="outline" aria-label={`Remove ${one.person}`} disabled={remove.isPending} onClick={() => remove.mutate(one.person)}>
              Remove
            </Button>
          </SettingsRow>
        ))}
        <form
          aria-label="Give a person a role"
          className="flex flex-wrap items-center gap-2 px-4 py-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (person.trim() !== "" && !add.isPending) {
              add.mutate();
            }
          }}
        >
          <Input aria-label="Person" className="w-44" placeholder="Person id" autoComplete="off" value={person} onChange={(event) => setPerson(event.target.value)} />
          <NativeSelect aria-label="Role" value={role} onChange={(event) => setRole(event.target.value as ProjectRole)}>
            {GRANTABLE_ROLES.map((choice) => (
              <NativeSelectOption key={choice} value={choice}>
                {ROLE_LABEL[choice]}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <Button type="submit" size="sm" variant="outline" disabled={person.trim() === "" || add.isPending}>
            Add person
          </Button>
        </form>
      </SettingsGroup>
      {add.isError ? <ProblemAlert message={messageOf(add.error)} /> : null}
      {remove.isError ? <ProblemAlert message={messageOf(remove.error)} /> : null}
    </SettingsCategory>
  );
}

function Body({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const client = useClient();
  const detail = useQuery({ queryKey: keys.projects.get(projectId), queryFn: () => client.projects.get({ projectId }), retry: false });
  return (
    <>
      <DialogHeader className="border-b px-6 pt-6 pb-4">
        <DialogTitle>{detail.data === undefined ? "Project settings" : `Project settings: ${detail.data.name}`}</DialogTitle>
        <DialogDescription id="project-settings-help">The settings of this project only. Linked folders stay where they are: removing a repo only unlinks it.</DialogDescription>
      </DialogHeader>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 py-4" data-slot="project-settings-body">
        {detail.isError ? <ProblemAlert message={messageOf(detail.error)} /> : null}
        {detail.isPending ? <Skeleton className="h-32 w-full" aria-label="Loading project" role="status" /> : null}
        {detail.isSuccess ? (
          // keyed by the stored copy so a save (or another writer) resets the draft to what is stored
          <>
            <GeneralSection key={detail.data.updatedAt} project={detail.data} />
            <SettingsCategory title="Repos" description="The folders this project keeps together.">
              <SettingsGroup className="px-4 pb-3">
                <ProjectRepos projectId={projectId} />
              </SettingsGroup>
            </SettingsCategory>
            <PeopleSection projectId={projectId} />
          </>
        ) : null}
      </div>
      <DialogFooter className="mx-0 mb-0 rounded-b-xl px-6 py-4">
        <Button type="button" variant="outline" onClick={() => { onClose(); navigate(`${SETTINGS_PATH}?tab=projects`); }}>
          All projects
        </Button>
      </DialogFooter>
    </>
  );
}

/** The modal. `projectId` null is closed; the last project stays rendered while the dialog fades out. */
export function ProjectSettingsDialog({ projectId, onClose }: { projectId: string | null; onClose: () => void }) {
  const shown = useLast(projectId);
  return (
    <Dialog open={projectId !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col gap-0 p-0 sm:max-w-2xl" aria-describedby="project-settings-help">
        {shown === null ? null : <Body key={shown} projectId={shown} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  );
}
