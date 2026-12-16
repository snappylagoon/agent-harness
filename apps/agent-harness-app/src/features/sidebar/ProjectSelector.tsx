import { createLocalization } from "@agent-harness/i18n";
import { useLocalization } from "@agent-harness/i18n/react";
import { useQuery } from "@tanstack/react-query";
import { CheckIcon, ChevronsUpDownIcon, PlusIcon, SettingsIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { navigate } from "../../router/Router";
import { BOARD_ROUTE } from "../../screens/board/paths";
import { LayoutScopeKind } from "../layout/Constants";
import { workspacePath } from "../navigation/Routes";
import { SETTINGS_PATH } from "../settings/SettingsNav";
import { useSidebarProject } from "./CurrentProject";
import { NewProjectDialog } from "./NewProjectDialog";
import { useTaskFolderFocusRefresh } from "../projects/TaskFolderFocus";
import { ProjectSettingsDialog } from "./ProjectSettingsDialog";
import { REVEAL_CELL, REVEAL_ROW, useRowReveal } from "./RowReveal";
import { Tip } from "./Tip";

// The project selector at the bottom of the sidebar (docs/specs/PROJECT_WORKSPACE_PLAN.md, 3.1): the current project's name and repo count, a
// menu of every project, then Tasks, Manage projects and Add folder, and "New project" as the first menu item, which opens the creation modal. There is
// no "No project" choice: chats with none are the Chats segment. The choice is `useCurrentProject()`.


/** "2 repos", "1 repo". */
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
  // The repo count is on the detail, as the old Projects segment read it.
  const detail = useQuery({ queryKey: keys.projects.get(current?.id ?? ""), queryFn: () => client.projects.get({ projectId: current?.id as string }), enabled: current !== null, retry: false });
  const hasProject = current !== null;
  useEffect(() => {
    if (!hasProject) {
      reveal.reset();
    }
  }, [hasProject]);
  const name = current?.name ?? engine.t("app.projects.select");
  const repos = detail.data === undefined ? null : repoCountLine(detail.data.repos.length, engine.t);
  return (
    // One state (`useRowReveal`) drives both animations: the selector's column shrinks while the button's column opens and the button fades in, with the same duration and easing.
    <div
      data-slot="project-selector-row"
      {...reveal.rowProps}
      data-reveal={reveal.revealed && hasProject}
      className={`${REVEAL_ROW} h-(--chrome-control-height) min-w-24 flex-1`}
    >
    <DropdownMenu onOpenChange={reveal.onMenuOpenChange}>
      <DropdownMenuTrigger
        aria-label={engine.t("app.projects.selected", { name })}
        aria-description={repos ?? undefined}
        title={name}
        className="flex h-(--chrome-control-height) min-w-0 items-center gap-1 rounded-lg px-1 text-left text-sm outline-none hover:bg-sidebar-accent focus-visible:ring-3 focus-visible:ring-sidebar-ring/50"
      >
        <span className="min-w-0 flex-1 truncate font-medium">{name}</span>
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
          <DropdownMenuItem key={project.id} aria-label={project.name} onClick={() => navigate(workspacePath({ kind: LayoutScopeKind.Project, id: project.id }))}>
            <span className="flex-1 truncate">{project.name}</span>
            {project.id === current?.id ? <CheckIcon aria-hidden="true" /> : null}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={current === null} onClick={() => navigate(BOARD_ROUTE)}>{engine.t("app.projects.tasks")}</DropdownMenuItem>
        <DropdownMenuItem onClick={() => navigate(`${SETTINGS_PATH}?tab=projects`)}>{engine.t("app.projects.manage")}</DropdownMenuItem>
        {/* The add-folder form lives in the Projects tab (`ProjectsTab`), so this opens that tab; it carries `add=folder` for a tab that reads it. */}
        <DropdownMenuItem onClick={() => navigate(`${SETTINGS_PATH}?tab=projects&add=folder`)}>{engine.t("app.projects.addFolder")}</DropdownMenuItem>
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
