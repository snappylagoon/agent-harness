import { useQuery } from "@tanstack/react-query";

import type { MethodResult } from "@agent-harness/client-sdk";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";

export type ProjectContextSummary = NonNullable<MethodResult<"sessions.workspace.get">["projectContext"]>;

export function hasProjectContext(summary: ProjectContextSummary | null | undefined): summary is ProjectContextSummary {
  return summary != null && (summary.contextFiles.length > 0 || summary.skills.length > 0);
}

export function ProjectContextCard({ summary, className = "" }: { readonly summary: ProjectContextSummary; readonly className?: string }) {
  if (!hasProjectContext(summary)) {
    return null;
  }
  return (
    <div
      role="status"
      aria-label="Project Context"
      data-slot="project-context-notice"
      className={`flex w-full flex-col gap-2 rounded-lg border bg-muted/30 px-3.5 py-2.5 text-xs text-muted-foreground ${className}`.trim()}
    >
      <div className="font-medium text-foreground">Project Context</div>
      {summary.contextFiles.length > 0 ? (
        <div className="flex flex-col gap-0.5">
          <span className="font-mono text-[11px] text-muted-foreground">[Context]</span>
          {summary.contextFiles.map((file) => (
            <span key={file} className="pl-2 font-mono text-foreground/90">
              {file}
            </span>
          ))}
        </div>
      ) : null}
      {summary.skills.length > 0 ? (
        <div className="flex flex-col gap-0.5">
          <span className="font-mono text-[11px] text-muted-foreground">[Skills]</span>
          <span className="pl-2 font-mono leading-relaxed text-foreground/90">{summary.skills.join(", ")}</span>
        </div>
      ) : null}
    </div>
  );
}

export function SessionProjectContextNotice({ sessionId }: { readonly sessionId: string }) {
  const client = useClient();
  const workspace = useQuery({
    queryKey: keys.sessions.workspace(sessionId),
    queryFn: () => client.sessions.workspace.get({ sessionId }),
    retry: false,
  });
  const bound = useQuery({
    queryKey: keys.sessions.project(sessionId),
    queryFn: () => client.sessions.project.get({ sessionId }),
    retry: false,
  });
  const projectId = bound.data?.project?.id ?? null;
  const project = useQuery({
    queryKey: keys.projects.get(projectId ?? ""),
    queryFn: () => client.projects.get({ projectId: projectId! }),
    enabled: projectId !== null && !hasProjectContext(workspace.data?.projectContext),
    retry: false,
  });
  const summary = hasProjectContext(workspace.data?.projectContext)
    ? workspace.data?.projectContext
    : project.data?.projectContext;
  if (!hasProjectContext(summary)) {
    return null;
  }
  return <ProjectContextCard summary={summary} />;
}

export function NewSessionProjectContextNotice({ projectId }: { readonly projectId: string | null }) {
  const client = useClient();
  const project = useQuery({
    queryKey: keys.projects.get(projectId ?? ""),
    queryFn: () => client.projects.get({ projectId: projectId! }),
    enabled: projectId !== null,
    retry: false,
  });
  if (projectId === null || !hasProjectContext(project.data?.projectContext)) {
    return null;
  }
  return <ProjectContextCard summary={project.data.projectContext} />;
}
