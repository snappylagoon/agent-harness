import { useLocalization } from "@agent-harness/i18n/react";
import { useQuery } from "@tanstack/react-query";
import { Layers2Icon, PlusIcon } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ProjectSpinner } from "../../features/activity/Spinners";
import { useActiveProjects } from "../../features/activity/useActivity";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { LayoutScopeKind } from "../../features/layout/Constants";
import { workspacePath } from "../../features/navigation/Routes";
import { NewProjectDialog } from "../../features/sidebar/NewProjectDialog";
import { Link } from "../../router/Router";

export function ProjectsScreen({ sidebar = false }: { sidebar?: boolean }) {
  const { engine } = useLocalization();
  const client = useClient();
  const projects = useQuery({ queryKey: keys.projects.list, queryFn: async () => (await client.projects.list({})).items });
  const [creating, setCreating] = useState(false);
  const active = useActiveProjects();
  return <section aria-label={sidebar ? engine.t("app.projects.list") : engine.t("app.projects.title")} className="flex min-h-0 min-w-0 flex-1 flex-col">
    <header className="flex h-(--chrome-height) shrink-0 items-center gap-2 border-b px-3"><span className="min-w-0 flex-1 truncate font-medium">{engine.t("app.projects.title")}</span><Button variant="ghost" size="icon-sm" className="size-(--chrome-control-height)" aria-label={engine.t("app.projects.new")} onClick={() => setCreating(true)}><PlusIcon /></Button></header>
    <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto p-2">
      {projects.isPending ? <p role="status">{engine.t("app.projects.loading")}</p> : projects.isError ? <p role="alert">{engine.t("app.projects.loadFailed")}</p> : (projects.data ?? []).length === 0 ? <p className="p-2 text-sm text-muted-foreground">{engine.t("app.projects.empty")}</p> : projects.data?.map((project) => <Link key={project.id} to={workspacePath({ kind: LayoutScopeKind.Project, id: project.id })} className="flex min-w-0 items-center gap-2 rounded-md p-2 text-sm hover:bg-accent"><Layers2Icon className="size-4 shrink-0" /><span className="truncate">{project.name}</span>{active.has(project.id) ? <ProjectSpinner /> : null}</Link>)}
    </div><NewProjectDialog open={creating} onOpenChange={setCreating} />
  </section>;
}
