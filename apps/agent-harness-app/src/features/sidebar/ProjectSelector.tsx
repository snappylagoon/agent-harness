import { createLocalization } from "@agent-harness/i18n";
import { useLocalization } from "@agent-harness/i18n/react";
import { useQuery } from "@tanstack/react-query";
import { ChevronsUpDownIcon, PlusIcon, SettingsIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ProjectSpinner, useProjectActivityLabel } from "../activity/Spinners";
import { useActiveProjects } from "../activity/useActivity";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { navigate } from "../../router/Router";
import { LayoutScopeKind } from "../layout/Constants";
import { workspacePath } from "../navigation/Routes";
import { SETTINGS_PATH } from "../settings/SettingsNav";
import { useSidebarProject } from "./CurrentProject";
import { NewProjectDialog } from "./NewProjectDialog";
import { useTaskFolderFocusRefresh } from "../projects/TaskFolderFocus";
import { ProjectSettingsDialog } from "./ProjectSettingsDialog";
import { REVEAL_CELL, REVEAL_ROW, useRowReveal } from "./RowReveal";
import { Tip } from "./Tip";



export const repoCountLine = (count: number, translate = createLocalization().t): string => translate("app.projects.repoCount", { count });

export function ProjectSelector() {
  const { engine } = useLocalization();
  const client = useClient();
  const [creating, setCreating] = useState(false);
  const [settingsFor, setSettingsFor] = useState<string | null>(null);
  const reveal = useRowReveal();
  const projectId = useSidebarProject();
  useTaskFolderFocusRefresh(projectId);
  const projects = useQuery({ queryKey: keys.projects.list, queryFn: async () => (await client.projects.list({})).items, retry: false });
  const current = projects.data?.find((project) => project.id === projectId) ?? null;
  const detail = useQuery({ queryKey: keys.projects.get(current?.id ?? ""), queryFn: () => client.projects.get({ projectId: current?.id as string }), enabled: current !== null, retry: false });
  const hasProject = current !== null;
  const active = useActiveProjects();
  const workingLabel = useProjectActivityLabel();
  const working = current !== null && active.has(current.id);
  useEffect(() => {
    if (!hasProject) {
      reveal.reset();
    }
  }, [hasProject]);
  const name = current?.name ?? engine.t("app.projects.select");
  const repos = detail.data === undefined ? null : repoCountLine(detail.data.repos.length, engine.t);
  return (
    <div
      data-slot="project-selector-row"
      {...reveal.rowProps}
      data-reveal={reveal.revealed && hasProject}
      className={`${REVEAL_ROW} h-(--chrome-control-height) min-w-24 flex-1`}
    >
    <DropdownMenu onOpenChange={reveal.onMenuOpenChange}>
      <DropdownMenuTrigger
        aria-label={engine.t("app.projects.selected", { name })}
        aria-description={[repos, working ? workingLabel : null].filter((part) => part !== null).join(", ") || undefined}
        title={name}
        className="flex h-(--chrome-control-height) min-w-0 items-center gap-1 rounded-lg px-1 text-left text-sm outline-none hover:bg-sidebar-accent focus-visible:ring-3 focus-visible:ring-sidebar-ring/50"
      >
        <span className="min-w-0 flex-1 truncate font-medium">{name}</span>
        {working ? <ProjectSpinner /> : null}
        {repos === null ? null : <span className="shrink-0 whitespace-nowrap text-xs text-muted-foreground">{repos}</span>}
        <ChevronsUpDownIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="min-w-56">
        <DropdownMenuItem onClick={() => setCreating(true)}>
          <PlusIcon aria-hidden="true" />
          {engine.t("app.projects.new")}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {(projects.data ?? []).map((project) => (
          <DropdownMenuItem key={project.id} aria-current={project.id === current?.id ? "true" : undefined} className="aria-[current=true]:bg-primary/10 aria-[current=true]:font-medium aria-[current=true]:shadow-[inset_2px_0_0_var(--primary)]" aria-label={project.name} aria-description={active.has(project.id) ? workingLabel : undefined} onClick={() => navigate(workspacePath({ kind: LayoutScopeKind.Project, id: project.id }))}>
            <span className="flex-1 truncate">{project.name}</span>
            {active.has(project.id) ? <ProjectSpinner /> : null}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => navigate(`${SETTINGS_PATH}?tab=projects`)}>{engine.t("app.projects.manage")}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
    {current === null ? null : (
      <div className={REVEAL_CELL} data-reveal={reveal.revealed}>
        <Tip label={engine.t("app.projects.settings")}>
          <button
            type="button"
            aria-label={engine.t("app.projects.settings")}
            className="flex size-(--chrome-control-height) shrink-0 items-center justify-center rounded-lg outline-none hover:bg-sidebar-accent focus-visible:ring-3 focus-visible:ring-sidebar-ring/50"
            onClick={() => {
              setSettingsFor(current.id);
              reveal.onDialogOpenChange(true);
            }}
          >
            <SettingsIcon className="size-4" aria-hidden="true" />
          </button>
        </Tip>
      </div>
    )}
    <ProjectSettingsDialog
      projectId={settingsFor}
      onClose={() => {
        setSettingsFor(null);
        reveal.onDialogOpenChange(false);
      }}
    />
    <NewProjectDialog open={creating} onOpenChange={setCreating} />
    </div>
  );
}
