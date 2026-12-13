import { useQuery } from "@tanstack/react-query";
import { CheckIcon, ChevronsUpDownIcon, PlusIcon, SettingsIcon } from "lucide-react";
import { useState } from "react";

import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { navigate } from "../../router/Router";
import { BOARD_ROUTE } from "../../screens/board/paths";
import { SETTINGS_PATH } from "../settings/SettingsNav";
import { useCurrentProject } from "./CurrentProject";
import { NewProjectDialog } from "./NewProjectDialog";
import { Tip } from "./Tip";

// The project selector at the bottom of the sidebar (docs/specs/PROJECT_WORKSPACE_PLAN.md, 3.1): the current project's name and repo count, a
// menu of every project, then Tasks, Manage projects and Add folder, and "New project" as the first menu item, which opens the creation modal. There is
// no "No project" choice: chats with none are the Chats segment. The choice is `useCurrentProject()`.

const NO_PROJECT_LABEL = "Select a project";

/** "2 repos", "1 repo". */
export const repoCountLine = (count: number): string => `${count} ${count === 1 ? "repo" : "repos"}`;

export function ProjectSelector() {
  const client = useClient();
  const [creating, setCreating] = useState(false);
  const [projectId, setProjectId] = useCurrentProject();
  const projects = useQuery({ queryKey: keys.projects.list, queryFn: async () => (await client.projects.list({})).items, retry: false });
  const current = projects.data?.find((project) => project.id === projectId) ?? null;
  // The repo count is on the detail, as the old Projects segment read it.
  const detail = useQuery({ queryKey: keys.projects.get(current?.id ?? ""), queryFn: () => client.projects.get({ projectId: current?.id as string }), enabled: current !== null, retry: false });
  const name = current?.name ?? NO_PROJECT_LABEL;
  const repos = detail.data === undefined ? null : repoCountLine(detail.data.repos.length);
  return (
    <div className="flex flex-col gap-1.5">
    {/* The row holds the trigger and the settings button as siblings (a button inside a button is invalid); the settings button sits left of the chevrons. */}
    <div className="group relative">
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`Project: ${name}`}
        className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm outline-none hover:bg-sidebar-accent focus-visible:ring-3 focus-visible:ring-sidebar-ring/50"
      >
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate font-medium">{name}</span>
          {repos === null ? null : <span className="truncate text-xs text-muted-foreground">{repos}</span>}
        </span>
        <ChevronsUpDownIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="min-w-56">
        <DropdownMenuItem onClick={() => setCreating(true)}>
          <PlusIcon aria-hidden="true" />
          New project
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {(projects.data ?? []).map((project) => (
          <DropdownMenuItem key={project.id} aria-label={project.name} onClick={() => setProjectId(project.id)}>
            <span className="flex-1 truncate">{project.name}</span>
            {project.id === current?.id ? <CheckIcon aria-hidden="true" /> : null}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={current === null} onClick={() => navigate(BOARD_ROUTE)}>Tasks</DropdownMenuItem>
        <DropdownMenuItem onClick={() => navigate(`${SETTINGS_PATH}?tab=projects`)}>Manage projects</DropdownMenuItem>
        {/* The add-folder form lives in the Projects tab (`ProjectsTab`), so this opens that tab; it carries `add=folder` for a tab that reads it. */}
        <DropdownMenuItem onClick={() => navigate(`${SETTINGS_PATH}?tab=projects&add=folder`)}>Add folder</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
    {current === null ? null : (
      <Tip label="Project settings" side="top">
        <button
          type="button"
          aria-label="Project settings"
          className="absolute top-1/2 right-8 flex size-6 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground opacity-0 outline-none group-focus-within:opacity-100 group-hover:opacity-100 hover:bg-sidebar-accent hover:text-foreground focus-visible:opacity-100 focus-visible:ring-3 focus-visible:ring-sidebar-ring/50 [@media(hover:none)]:opacity-100"
          onClick={() => navigate(`${SETTINGS_PATH}?tab=projects&project=${encodeURIComponent(current.id)}`)}
        >
          <SettingsIcon className="size-4" aria-hidden="true" />
        </button>
      </Tip>
    )}
    </div>
    <NewProjectDialog open={creating} onOpenChange={setCreating} />
    </div>
  );
}
