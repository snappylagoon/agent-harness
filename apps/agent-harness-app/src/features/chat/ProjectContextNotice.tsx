import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FileTextIcon, RefreshCwIcon, XIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import type { MethodResult } from "@agent-harness/client-sdk";
import { ProjectContextKind } from "@agent-harness/protocol/ProjectContextKind";

import { Button } from "@/components/ui/button";
import { FadeText } from "@/components/ui/fade-text";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { inspect } from "../inspect/Inspect";
import { SkillIcon } from "../kinds/KindIcons";
import { REVEAL_CELL, REVEAL_ROW, useRowReveal } from "../sidebar/RowReveal";
import { Markdown } from "../markdown/Markdown";
import { useFadeScroll } from "../../lib/useFadeScroll";
import { resolveViewer } from "../viewer/Registry";
import { SuspendedCodeViewer } from "../viewer/LazyCodeViewer";

export type ProjectContextSummary = NonNullable<MethodResult<"projects.get">["projectContext"]>;

export type ProjectContextRef = { readonly kind: ProjectContextKind; readonly name: string };

export function hasProjectContext(summary: ProjectContextSummary | null | undefined): summary is ProjectContextSummary {
  return summary != null && (summary.contextFiles.length > 0 || summary.skills.length > 0);
}

function ContextRow({ icon, name, onOpen, onRemove }: { readonly icon: ReactNode; readonly name: string; readonly onOpen: () => void; readonly onRemove?: () => void }) {
  const reveal = useRowReveal();
  return (
    <div data-slot="project-context-row" {...(onRemove === undefined ? {} : reveal.rowProps)} className={`${onRemove === undefined ? "flex" : REVEAL_ROW} h-8 min-w-0 flex-1 items-center rounded-md hover:bg-muted has-focus-visible:bg-muted`}>
      <Button type="button" variant="ghost" size="sm" title={name} aria-label={name} className="h-8 min-w-0 flex-1 justify-start gap-2 px-2 font-mono text-xs font-normal text-muted-foreground hover:bg-transparent hover:text-foreground" onClick={onOpen}>
        <span aria-hidden className="shrink-0">{icon}</span>
        <FadeText className="flex-1 text-left">{name}</FadeText>
      </Button>
      {onRemove === undefined ? null : <div className={REVEAL_CELL} data-reveal={reveal.revealed}><Button type="button" variant="ghost" size="icon-xs" className="mr-1 shrink-0 text-muted-foreground hover:text-foreground" aria-label={"Remove " + name + " from context"} title={"Remove " + name + " from context"} onClick={onRemove}><XIcon aria-hidden="true" className="size-3.5" /></Button></div>}
    </div>
  );
}

export function ProjectContextCard({ summary, onOpen, onRemove, onRefresh, refreshing = false }: {
  readonly summary: ProjectContextSummary;
  readonly onOpen: (ref: ProjectContextRef) => void;
  readonly onRemove?: (name: string) => void;
  readonly onRefresh?: () => void;
  readonly refreshing?: boolean;
}) {
  const fade = useFadeScroll<HTMLUListElement>({ gutter: "auto" });
  if (!hasProjectContext(summary) && onRefresh === undefined) return null;
  return (
    <section aria-label="Project context" data-slot="project-context-notice" className="@container/project-context flex w-full flex-col gap-1">
      {onRefresh === undefined ? null : <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">Context and skills</span>
        <Button type="button" variant="ghost" size="xs" disabled={refreshing} aria-label="Refresh project context" onClick={onRefresh}>
          <RefreshCwIcon aria-hidden="true" className={refreshing ? "size-3 animate-spin" : "size-3"} />Refresh
        </Button>
      </div>}
      {summary.contextFiles.length > 0 ? <ul aria-label="Context files" className="grid grid-cols-1 gap-1 @sm/project-context:grid-cols-2">
        {summary.contextFiles.map((file) => <li key={file} className="flex min-w-0">
          <ContextRow icon={<FileTextIcon className="size-3.5" />} name={file} onOpen={() => onOpen({ kind: ProjectContextKind.ContextFile, name: file })} onRemove={onRemove === undefined ? undefined : () => onRemove(file)} />
        </li>)}
      </ul> : null}
      {summary.skills.length > 0 ? <ul ref={fade.ref} onScroll={fade.onScroll} style={fade.style} {...fade.attributes} aria-label="Skills" className="grid max-h-40 grid-cols-1 gap-1 overflow-y-auto @sm/project-context:grid-cols-2">
        {summary.skills.map((skill) => <li key={skill} className="flex min-w-0">
          <ContextRow icon={<SkillIcon className="size-3.5" />} name={skill} onOpen={() => onOpen({ kind: ProjectContextKind.Skill, name: skill })} />
        </li>)}
      </ul> : null}
      {!hasProjectContext(summary) ? <p role="status" className="px-2 py-1 text-xs text-muted-foreground">No context selected. Refresh to fetch all context and skills again.</p> : null}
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
  /** A skill of the project that is not mounted is drawn as Markdown, its front matter as a YAML block. */
  const skillText = item.kind === ProjectContextKind.Skill ? file.data.content.replace(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/, "```yaml\n$1\n```\n") : null;
  return (
    <>
      {file.data.truncated ? <p className="text-xs text-muted-foreground">Truncated: only the start of the file is shown.</p> : null}
      {skillText === null ? (
        <div className="h-[70vh] min-h-0 overflow-hidden rounded-md border">
          <SuspendedCodeViewer path={file.data.path} content={file.data.content} language={resolveViewer(file.data.path).language} wrap />
        </div>
      ) : (
        <div role="document" aria-label="The instructions" className="h-[70vh] min-h-0 overflow-auto rounded-md border p-3 text-sm">
          <Markdown>{skillText}</Markdown>
        </div>
      )}
    </>
  );
}

export function NewSessionProjectContextNotice({ projectId, excludedFiles = [], onRemove, onRestore }: {
  readonly projectId: string | null;
  readonly excludedFiles?: readonly string[];
  readonly onRemove?: (name: string) => void;
  readonly onRestore?: () => void;
}) {
  const client = useClient();
  const [opened, setOpened] = useState<ProjectContextRef | null>(null);
  const queries = useQueryClient();
  /** A mounted skill opens in the shared skill viewer; a context file, or a skill only the project's folders hold, opens its text. */
  const open = async (ref: ProjectContextRef): Promise<void> => {
    if (ref.kind === ProjectContextKind.Skill) {
      const mounted = await queries.ensureQueryData({ queryKey: keys.commands.skills, queryFn: async () => (await client.skills.list({})).items }).catch(() => []);
      if (mounted.some((skill) => skill.name === ref.name)) {
        inspect({ kind: "skill", name: ref.name });
        return;
      }
    }
    setOpened(ref);
  };
  const project = useQuery({
    queryKey: keys.projects.get(projectId ?? ""),
    queryFn: () => client.projects.get({ projectId: projectId! }),
    enabled: projectId !== null,
    retry: false,
  });
  if (projectId === null || project.data === undefined) {
    return null;
  }
  return (
    <>
      <ProjectContextCard summary={{ contextFiles: (project.data.projectContext?.contextFiles ?? []).filter((name) => !excludedFiles.includes(name)), skills: project.data.projectContext?.skills ?? [] }}
        onOpen={(ref) => void open(ref)} onRemove={onRemove} refreshing={project.isFetching} onRefresh={() => {
          void project.refetch().then((result) => {
            if (!result.isError) {
              onRestore?.();
              void queries.invalidateQueries({ queryKey: keys.projects.contextOf(projectId) });
            }
          });
        }} />
      {project.isRefetchError ? <p role="alert" className="text-xs text-destructive">Could not refresh project context. Try Refresh again.</p> : null}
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
