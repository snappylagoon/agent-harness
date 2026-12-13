import { useQuery } from "@tanstack/react-query";
import { FolderClosed, PlusIcon } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { LayoutScopeKind } from "../../features/layout/Constants";
import { workspacePath } from "../../features/navigation/Routes";
import { NewProjectDialog } from "../../features/sidebar/NewProjectDialog";
import { Link } from "../../router/Router";

export function ProjectsScreen({ sidebar = false }: { sidebar?: boolean }) {
  const client = useClient();
  const projects = useQuery({ queryKey: keys.projects.list, queryFn: async () => (await client.projects.list({})).items });
  const [creating, setCreating] = useState(false);
  return <section aria-label={sidebar ? "Project list" : "Projects"} className="flex min-h-0 min-w-0 flex-1 flex-col">
    <header className="flex h-(--chrome-height) shrink-0 items-center gap-2 border-b px-3"><span className="min-w-0 flex-1 truncate font-medium">Projects</span><Button variant="ghost" size="icon-sm" className="size-(--chrome-control-height)" aria-label="New project" onClick={() => setCreating(true)}><PlusIcon /></Button></header>
    <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto p-2">
      {projects.isPending ? <p role="status">Loading projects...</p> : projects.isError ? <p role="alert">Projects could not be loaded.</p> : (projects.data ?? []).length === 0 ? <p className="p-2 text-sm text-muted-foreground">Create a project to get started.</p> : projects.data?.map((project) => <Link key={project.id} to={workspacePath({ kind: LayoutScopeKind.Project, id: project.id })} className="flex min-w-0 items-center gap-2 rounded-md p-2 text-sm hover:bg-accent"><FolderClosed className="size-4 shrink-0" /><span className="truncate">{project.name}</span></Link>)}
    </div><NewProjectDialog open={creating} onOpenChange={setCreating} />
  </section>;
}
