import { useQuery } from "@tanstack/react-query";
import { FileTextIcon, SparklesIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import type { MethodResult } from "@agent-harness/client-sdk";
import { ProjectContextKind } from "@agent-harness/protocol/ProjectContextKind";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { inspect } from "../inspect/Inspect";
import { useFadeScroll } from "../../lib/useFadeScroll";
import { resolveViewer } from "../viewer/Registry";
import { SuspendedCodeViewer } from "../viewer/LazyCodeViewer";

export type ProjectContextSummary = NonNullable<MethodResult<"projects.get">["projectContext"]>;

export type ProjectContextRef = { readonly kind: ProjectContextKind; readonly name: string };

export function hasProjectContext(summary: ProjectContextSummary | null | undefined): summary is ProjectContextSummary {
  return summary != null && (summary.contextFiles.length > 0 || summary.skills.length > 0);
}

function ContextRow({ icon, name, onOpen }: { readonly icon: ReactNode; readonly name: string; readonly onOpen: () => void }) {
  return (
    <Button type="button" variant="ghost" size="sm" className="h-8 w-full justify-start gap-2 px-2 font-mono text-xs font-normal text-muted-foreground hover:text-foreground" onClick={onOpen}>
      <span aria-hidden className="shrink-0">{icon}</span>
      <span className="min-w-0 truncate">{name}</span>
    </Button>
  );
}

export function ProjectContextCard({ summary, onOpen }: { readonly summary: ProjectContextSummary; readonly onOpen: (ref: ProjectContextRef) => void }) {
  const fade = useFadeScroll<HTMLUListElement>({ gutter: "auto" });
  if (!hasProjectContext(summary)) {
    return null;
  }
  return (
    <section aria-label="Project context" data-slot="project-context-notice" className="flex w-full flex-col gap-1">
      {summary.contextFiles.length > 0 ? (
        <div className="flex flex-wrap items-center gap-x-2">
          {summary.contextFiles.map((file) => (
            <ContextRow key={file} icon={<FileTextIcon className="size-3.5" />} name={file} onOpen={() => onOpen({ kind: ProjectContextKind.ContextFile, name: file })} />
          ))}
        </div>
      ) : null}
      {summary.skills.length > 0 ? (
        <ul ref={fade.ref} onScroll={fade.onScroll} style={fade.style} {...fade.attributes} aria-label="Skills" className="flex max-h-40 flex-col overflow-y-auto">
          {summary.skills.map((skill) => (
            <li key={skill}>
              <ContextRow icon={<SparklesIcon className="size-3.5" />} name={skill} onOpen={() => onOpen({ kind: ProjectContextKind.Skill, name: skill })} />
            </li>
          ))}
        </ul>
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
  /** A skill opens in the shared skill viewer (the inspect dialog); a context file opens its text. */
  const open = (ref: ProjectContextRef): void => (ref.kind === ProjectContextKind.Skill ? inspect({ kind: "skill", name: ref.name }) : setOpened(ref));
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
      <ProjectContextCard summary={project.data.projectContext} onOpen={open} />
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
