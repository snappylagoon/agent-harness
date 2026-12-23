import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PencilIcon } from "lucide-react";
import { useReducer, useState } from "react";

import type { MethodResult } from "@agent-harness/client-sdk";
import { SkillReferenceSource } from "../../../../../packages/core/src/SkillReferences";
import type { SkillReferenceStatus } from "../../../../../packages/core/src/SkillReferences";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DocumentView, YamlPreview } from "@/components/ui/document-view";
import { Textarea } from "@/components/ui/textarea";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { toPreviewYaml } from "../../lib/PreviewYaml";
import { notifySuccess } from "../../lib/Toast";
import { Link } from "../../router/Router";
import { Loading, Muted, Section } from "../inspect/Parts";
import { Markdown } from "../markdown/Markdown";
import { chipView, mcpLink, toolLink } from "../settings/SkillReferences";
import { SkillEditEventKind, SkillEditState, canSaveSkill, reduceSkillEdit } from "./SkillEdit";

/** `modal`: stacked, for a dialog. `page`: instructions beside the tools, for a full screen. */
export const SkillViewerLayout = { Modal: "modal", Page: "page" } as const;
export type SkillViewerLayout = (typeof SkillViewerLayout)[keyof typeof SkillViewerLayout];

type References = MethodResult<"skills.get">["skill"]["references"];

function ReferenceChip({ id, status, source, to, detail, onNavigate }: { id: string; status: SkillReferenceStatus; source: SkillReferenceSource; to: string; detail: string | null; onNavigate?: () => void }) {
  const view = chipView(status, source);
  return (
    <li data-reference={id} data-status={status} data-source={source}>
      <Link to={to} onClick={onNavigate} className="inline-flex max-w-full items-center gap-1.5">
        <Badge variant={view.variant} className={`font-mono ${view.className}`}>{id}</Badge>
        <span className="text-xs text-muted-foreground">{[view.label, view.note, detail].filter((part) => part !== null).join(", ")}</span>
      </Link>
    </li>
  );
}

function ReferencesSection({ references, onNavigate }: { references: References; onNavigate?: () => void }) {
  const empty = references.tools.length === 0 && references.mcpServers.length === 0;
  return (
    <Section title="References">
      {empty ? (
        <Muted>It refers to no tool or MCP server.</Muted>
      ) : (
        <>
          <ul className="flex flex-col gap-1.5">
            {references.tools.map((tool) => (
              <ReferenceChip key={`tool:${tool.source}:${tool.name}`} id={tool.name} status={tool.status} source={tool.source} to={toolLink(tool.name)} onNavigate={onNavigate} detail={[tool.server === null ? null : `server ${tool.server}`, tool.plugin === null ? null : `plugin ${tool.plugin}`, tool.candidates.length === 0 ? null : `fits ${tool.candidates.join(" or ")}`].filter((part) => part !== null).join("; ") || null} />
            ))}
            {references.mcpServers.map((server) => (
              <ReferenceChip key={`mcp:${server.id}`} id={server.id} status={server.status} source={server.source} to={mcpLink()} onNavigate={onNavigate} detail="MCP server" />
            ))}
          </ul>
          <Muted>Detected ones were found by name in the instructions and are advisory.</Muted>
        </>
      )}
    </Section>
  );
}

function SkillEditor({ name, source, files, onDone }: { name: string; source: string; files: Readonly<Record<string, string>>; onDone: () => void }) {
  const client = useClient();
  const queries = useQueryClient();
  const [edit, send] = useReducer(reduceSkillEdit, { state: SkillEditState.Editing, draft: source });
  const save = useMutation({
    mutationFn: (skillMd: string) => client.skills.put({ name, skillMd, files: { ...files } }),
    onSuccess: async () => {
      send({ kind: SkillEditEventKind.Saved });
      notifySuccess(`Saved ${name}.`);
      await queries.invalidateQueries({ queryKey: ["commands"] });
      onDone();
    },
    onError: (error) => send({ kind: SkillEditEventKind.Rejected, message: messageOf(error) }),
  });
  if (edit.state === SkillEditState.Viewing) {
    return null;
  }
  const saving = edit.state === SkillEditState.Saving;
  return (
    <div className="flex flex-col gap-2" data-slot="skill-editor">
      <Textarea aria-label="SKILL.md" spellCheck={false} disabled={saving} value={edit.draft} className="min-h-80 font-mono text-xs" onChange={(event) => send({ kind: SkillEditEventKind.Change, draft: event.target.value })} />
      {edit.state === SkillEditState.Failed ? <ProblemAlert message={edit.message} /> : null}
      <div className="flex items-center gap-2">
        <Button type="button" size="sm" disabled={!canSaveSkill(edit, source)} onClick={() => { send({ kind: SkillEditEventKind.Save }); save.mutate(edit.draft); }}>
          {saving ? "Saving…" : "Save"}
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={saving} onClick={onDone}>Cancel</Button>
      </div>
    </div>
  );
}

export type SkillViewerProps = {
  readonly name: string;
  readonly layout: SkillViewerLayout;
  readonly view?: DocumentView;
  /** The person may write skills (an operator); the viewer still edits only a skill of their own. */
  readonly canEdit?: boolean;
  /** A tool or server link was followed (a dialog closes itself here). */
  readonly onNavigate?: () => void;
};

/** One skill: its instructions as Markdown, the tools it names and, for a skill of the person's own, an editor. Shared by the inspect dialog and the skill page. */
export function SkillViewer({ name, layout, view = DocumentView.Form, canEdit = false, onNavigate }: SkillViewerProps) {
  const client = useClient();
  const skill = useQuery({ queryKey: keys.commands.skill(name), queryFn: async () => (await client.skills.get({ name })).skill, retry: false });
  const [editing, setEditing] = useState(false);
  if (skill.data === undefined) {
    return <Loading what="the skill" error={skill.error} />;
  }
  const one = skill.data;
  const declared = one.references.tools.filter((tool) => tool.source !== SkillReferenceSource.Detected);
  const documented = new Set(declared.map((tool) => tool.name));
  const additional = [...new Set([...one.allowedTools, ...one.linkedTools])].filter((tool) => !documented.has(tool));
  if (view === DocumentView.Yaml) {
    return <YamlPreview label="Skill YAML" text={toPreviewYaml({
      name: one.name,
      description: one.description,
      loading: one.loading,
      "user-invocable": one.userInvocable,
      inputs: Object.fromEntries(one.inputs.map((input) => [input.name, input.description])),
      "allowed-tools": one.allowedTools,
      tools: [...documented, ...additional],
      instructions: one.body,
    })} />;
  }
  const source = one.skillMd;
  const editable = canEdit && one.editable && source !== null;
  const instructions = (
    <Section title="Instructions">
      {editing && source !== null ? (
        <SkillEditor name={name} source={source} files={one.files} onDone={() => setEditing(false)} />
      ) : (
        <div aria-label="The instructions" role="document" className="max-h-[60vh] overflow-auto rounded-md border bg-muted/30 p-3 text-sm">
          <Markdown>{one.body}</Markdown>
        </div>
      )}
    </Section>
  );
  const tools = (
    <div className="flex flex-col gap-4">
      <Section title="Tools">
        {declared.length === 0 && additional.length === 0 ? <Muted>No tools declared or linked.</Muted> : (
          <ul className="flex flex-col gap-1.5">
            {declared.map((tool) => <ReferenceChip key={`${tool.source}:${tool.name}`} id={tool.name} status={tool.status} source={tool.source} to={toolLink(tool.name)} onNavigate={onNavigate} detail={one.linkedTools.includes(tool.name) ? "linked script" : null} />)}
            {additional.map((tool) => (
              <li key={tool}>
                <Link to={toolLink(tool)} onClick={onNavigate} className="inline-flex items-center gap-1.5">
                  <Badge variant="outline" className="font-mono">{tool}</Badge>
                  {one.linkedTools.includes(tool) ? <span className="text-xs text-muted-foreground">linked script</span> : null}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <ReferencesSection references={one.references} onNavigate={onNavigate} />
    </div>
  );
  return (
    <div className="flex flex-col gap-4" data-slot="skill-viewer" data-layout={layout}>
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge variant="secondary">{one.loading === "inline" ? "always in the system message" : "loaded when used"}</Badge>
        <Badge variant="outline">{one.plugin ?? "no plugin"}</Badge>
        {editable && !editing ? (
          <Button type="button" size="xs" variant="outline" className="ml-auto" aria-label={`Edit ${one.name}`} onClick={() => setEditing(true)}>
            <PencilIcon aria-hidden="true" data-icon="inline-start" />
            Edit
          </Button>
        ) : null}
      </div>
      <Muted>{one.description}</Muted>
      <Section title="How it is called">
        <p className="text-sm">
          {one.userInvocable ? (
            <>
              You type <code className="font-mono text-xs">${one.name}</code> or <code className="font-mono text-xs">/{one.name}</code>, and the model calls it with its <code className="font-mono text-xs">skills</code> tool when the request fits the description.
            </>
          ) : (
            <>Only the model calls it, with its <code className="font-mono text-xs">skills</code> tool, when the request fits the description.</>
          )}
        </p>
      </Section>
      {one.inputs.length === 0 ? null : (
        <Section title="Inputs">
          <ul className="flex flex-col gap-1 text-sm">
            {one.inputs.map((input) => (
              <li key={input.name}>
                <code className="font-mono text-xs">{input.name}</code> <span className="text-muted-foreground">{input.description}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}
      {layout === SkillViewerLayout.Page ? (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(16rem,1fr)]">
          {instructions}
          {tools}
        </div>
      ) : (
        <>
          {tools}
          {instructions}
        </>
      )}
    </div>
  );
}
