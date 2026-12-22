import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import type { MethodResult } from "@agent-harness/client-sdk";
import { ProjectContextKind } from "@agent-harness/protocol/ProjectContextKind";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { resolveViewer } from "../viewer/Registry";
import { SuspendedCodeViewer } from "../viewer/LazyCodeViewer";

export type ProjectContextSummary = NonNullable<MethodResult<"projects.get">["projectContext"]>;

export type ProjectContextRef = { readonly kind: ProjectContextKind; readonly name: string };

export function hasProjectContext(summary: ProjectContextSummary | null | undefined): summary is ProjectContextSummary {
  return summary != null && (summary.contextFiles.length > 0 || summary.skills.length > 0);
}

function ContextLink({ name, onOpen }: { readonly name: string; readonly onOpen: () => void }) {
  return (
    <Button type="button" variant="link" size="xs" className="h-auto p-0 font-mono whitespace-normal" onClick={onOpen}>
      {name}
    </Button>
  );
}

export function ProjectContextCard({ summary, onOpen }: { readonly summary: ProjectContextSummary; readonly onOpen: (ref: ProjectContextRef) => void }) {
  if (!hasProjectContext(summary)) {
    return null;
  }
  return (
    <section aria-label="Project Context" data-slot="project-context-notice" className="flex w-full flex-col gap-2 rounded-lg border bg-muted/30 px-3.5 py-2.5 text-xs text-muted-foreground">
      <div className="font-medium text-foreground">Project Context</div>
      {summary.contextFiles.length > 0 ? (
        <div className="flex flex-col items-start gap-0.5">
          <span className="font-mono text-[11px] text-muted-foreground">[Context]</span>
          {summary.contextFiles.map((file) => (
            <span key={file} className="pl-2">
              <ContextLink name={file} onOpen={() => onOpen({ kind: ProjectContextKind.ContextFile, name: file })} />
            </span>
          ))}
        </div>
      ) : null}
      {summary.skills.length > 0 ? (
        <div className="flex flex-col gap-0.5">
          <span className="font-mono text-[11px] text-muted-foreground">[Skills]</span>
          <ul className="flex flex-wrap gap-x-3 gap-y-1 pl-2">
            {summary.skills.map((skill) => (
              <li key={skill}>
                <ContextLink name={skill} onOpen={() => onOpen({ kind: ProjectContextKind.Skill, name: skill })} />
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

function ProjectContextViewer({ projectId, item }: { readonly projectId: string; readonly item: ProjectContextRef }) {
  const client = useClient();
  const file = useQuery({
    queryKey: keys.projects.context(projectId, item.kind, item.name),
    queryFn: () => client.projects.context.get({ projectId, kind: item.kind, name: item.name }),
    retry: false,
  });
  if (file.isError) {
    return (
      <div role="alert" className="flex items-center gap-2 text-sm text-muted-foreground">
        <span className="min-w-0 flex-1">{file.error.message}</span>
        <Button type="button" size="xs" variant="outline" onClick={() => void file.refetch()}>
          Retry
        </Button>
      </div>
    );
  }
  if (file.data === undefined) {
    return <div role="status" aria-busy="true" aria-label="Loading the file" className="h-[70vh]" />;
  }
  return (
    <>
      {file.data.truncated ? <p className="text-xs text-muted-foreground">Truncated: only the start of the file is shown.</p> : null}
      <div className="h-[70vh] min-h-0 overflow-hidden rounded-md border">
        <SuspendedCodeViewer path={file.data.path} content={file.data.content} language={resolveViewer(file.data.path).language} wrap />
      </div>
    </>
  );
}

export function NewSessionProjectContextNotice({ projectId }: { readonly projectId: string | null }) {
  const client = useClient();
  const [opened, setOpened] = useState<ProjectContextRef | null>(null);
  const project = useQuery({
    queryKey: keys.projects.get(projectId ?? ""),
    queryFn: () => client.projects.get({ projectId: projectId! }),
    enabled: projectId !== null,
    retry: false,
  });
  if (projectId === null || !hasProjectContext(project.data?.projectContext)) {
    return null;
  }
  return (
    <>
      <ProjectContextCard summary={project.data.projectContext} onOpen={setOpened} />
      <Dialog open={opened !== null} onOpenChange={(open) => { if (!open) setOpened(null); }}>
        {opened === null ? null : (
          <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col sm:max-w-3xl" aria-describedby={undefined}>
            <DialogHeader>
              <DialogTitle className="truncate font-mono">{opened.name}</DialogTitle>
            </DialogHeader>
            <ProjectContextViewer projectId={projectId} item={opened} />
          </DialogContent>
        )}
      </Dialog>
    </>
  );
}
