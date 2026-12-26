import { useQuery } from "@tanstack/react-query";
import { ArrowLeftIcon } from "lucide-react";
import { useState } from "react";


import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DocumentView, DocumentViewSwitch, YamlPreview } from "@/components/ui/document-view";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { SettingsTable } from "@/features/settings/SettingsTable";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { toPreviewYaml } from "../../lib/PreviewYaml";
import { SkillIcon } from "../kinds/KindIcons";
import { originLabel, readOnlyTools } from "../settings/Mcp";
import { StatusBadge } from "../settings/McpServers";
import { closeInspect, inspect, inspectBack, useInspected } from "./Inspect";
import type { Inspected } from "./Inspect";
import { Loading, Muted, Section } from "./Parts";
import { schemaNote, schemaRows } from "./Schema";
import { SkillViewer, SkillViewerLayout } from "../skills/SkillViewer";
import { useIsOperator } from "../settings/SettingsSidebar";



function SchemaView({ schema, label }: { schema: Readonly<Record<string, unknown>>; label: string }) {
  const rows = schemaRows(schema);
  const note = schemaNote(schema);
  return (
    <div className="flex flex-col gap-2">
      {note === null ? (
        <SettingsTable aria-label={`${label} properties`} columns={["29%", "18%", "auto"]} minWidth={24}>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Type</TableHead>
              <TableHead>Description</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.name} data-property={row.name}>
                <TableCell className="align-top">
                  <code className="font-mono text-xs">{row.name}</code>
                  {row.required ? <Badge variant="secondary" className="ml-1.5">required</Badge> : null}
                </TableCell>
                <TableCell className="align-top font-mono text-xs whitespace-normal">{row.type}</TableCell>
                <TableCell className="align-top whitespace-normal text-muted-foreground">
                  {row.description}
                  {row.choices.length === 0 ? null : <span className="block text-xs">One of: {row.choices.join(", ")}</span>}
                  {row.defaultValue === null ? null : <span className="block text-xs">Default: <code>{row.defaultValue}</code></span>}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </SettingsTable>
      ) : (
        <Muted>{note}</Muted>
      )}
      <details className="text-sm">
        <summary className="cursor-pointer text-muted-foreground">The schema itself</summary>
        <pre aria-label={`${label} schema`} className="mt-2 max-h-64 overflow-auto rounded-md bg-muted p-3 font-mono text-xs">{JSON.stringify(schema, null, 2)}</pre>
      </details>
    </div>
  );
}


function UsedBySkills({ skills }: { skills: readonly string[] }) {
  return skills.length === 0 ? null : (
    <Section title="Used by skills">
      <div className="flex flex-wrap gap-1.5">
        {skills.map((skill) => (
          <Button key={skill} type="button" variant="outline" size="xs" className="font-mono" onClick={() => inspect({ kind: "skill", name: skill })}><SkillIcon aria-hidden="true" data-icon="inline-start" />{skill}</Button>
        ))}
      </div>
    </Section>
  );
}

function ToolBody({ name, view }: { name: string; view: DocumentView }) {
  const client = useClient();
  const tool = useQuery({ queryKey: keys.commands.tool(name), queryFn: async () => (await client.tools.get({ name })).tool, retry: false });
  if (tool.data === undefined) {
    return <Loading what="the tool" error={tool.error} />;
  }
  const one = tool.data;
  if (view === DocumentView.Yaml) {
    return <YamlPreview label="Tool YAML" text={toPreviewYaml({
      name: one.name,
      description: one.description,
      access: one.access,
      input_schema: one.inputSchema,
      output_schema: one.outputSchema,
    })} />;
  }
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge variant={one.access === "write" ? "outline" : "secondary"}>{one.access === "write" ? "can change things: asks first" : "only reads"}</Badge>
        {one.server === null ? <Badge variant="outline">{one.plugin ?? "no plugin"}</Badge> : (
          <Button type="button" variant="outline" size="xs" onClick={() => inspect({ kind: "mcp", id: one.server! })}>
            MCP server {one.server}
          </Button>
        )}
      </div>
      <Muted>{one.description}</Muted>
      <UsedBySkills skills={one.usedBySkills} />
      <Section title="Input">
        <SchemaView schema={one.inputSchema} label="Input" />
      </Section>
      <Section title="Result">
        {one.outputSchema === null ? <Muted>It returns text; it declares no structure.</Muted> : <SchemaView schema={one.outputSchema} label="Result" />}
      </Section>
    </div>
  );
}

function McpBody({ id, view }: { id: string; view: DocumentView }) {
  const client = useClient();
  const list = useQuery({ queryKey: keys.mcp.servers, queryFn: async () => (await client.mcp.servers.list({})).items, retry: false });
  if (list.data === undefined) {
    return <Loading what="the server" error={list.error} />;
  }
  const server = list.data.find((one) => one.id === id);
  if (server === undefined) {
    return <Muted>No server named {id} is declared now.</Muted>;
  }
  if (view === DocumentView.Yaml) {
    return <YamlPreview label="MCP server YAML" text={toPreviewYaml({
      id: server.id,
      transport: server.transport,
      target: server.target,
      enabled: server.enabled,
      loading: server.loading,
      tools: server.tools,
    })} />;
  }
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-1.5">
        <StatusBadge server={server} />
        <Badge variant="secondary">{server.transport}</Badge>
        <Badge variant="outline">{originLabel(server.origin)}</Badge>
      </div>
      {server.status === "failed" ? <p role="alert" className="text-sm text-destructive">{server.error}</p> : null}
      <Section title="Address">
        <p className="rounded-md bg-muted p-3 font-mono text-xs break-all">{server.target}</p>
        <Muted>A token or key is never shown: a server holds it as the name of an environment variable.</Muted>
      </Section>
      <Section title={`Tools (${server.tools.length}, ${readOnlyTools(server)} read-only)`}>
        {server.tools.length === 0 ? (
          <Muted>No tool: the server is not connected.</Muted>
        ) : (
          <ul className="flex flex-col divide-y rounded-md border" aria-label={`Tools of ${server.id}`}>
            {server.tools.map((tool) => (
              <li key={tool.name} className="flex flex-col gap-0.5 px-3 py-2">
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" className="font-mono text-xs font-medium underline-offset-2 hover:underline focus-visible:underline" onClick={() => inspect({ kind: "tool", name: tool.name })}>
                    {tool.name}
                  </button>
                  <Badge variant={tool.access === "read" ? "secondary" : "outline"}>{tool.access}</Badge>
                </div>
                {tool.description === "" ? null : <span className="text-sm text-muted-foreground">{tool.description}</span>}
              </li>
            ))}
          </ul>
        )}
        <Muted>A tool is read-only only when the server says so and the server is trusted; every other tool asks first.</Muted>
      </Section>
    </div>
  );
}

const TITLE: Readonly<Record<Inspected["kind"], string>> = { skill: "Skill", tool: "Tool", mcp: "MCP server" };
const nameOf = (target: Inspected): string => (target.kind === "mcp" ? target.id : target.name);

export function InspectDialog() {
  const { current, back } = useInspected();
  return (
    <Dialog open={current !== null} onOpenChange={(open) => (open ? undefined : closeInspect())}>
      {current === null ? null : <Inspection key={`${current.kind}:${nameOf(current)}`} current={current} back={back} />}
    </Dialog>
  );
}

function Inspection({ current, back }: { readonly current: Inspected; readonly back: Inspected | null }) {
  const [view, setView] = useState<DocumentView>(DocumentView.Form);
  const operator = useIsOperator();
  return (
    <DialogContent scrollable showCloseButton={false} className="sm:max-w-2xl" data-inspect={current.kind} data-document-dialog="">
      <DialogHeader>
        {back === null ? null : (
          <Button type="button" variant="ghost" size="xs" className="-ml-2 w-fit" onClick={inspectBack}>
            <ArrowLeftIcon aria-hidden="true" data-icon="inline-start" />
            Back to {nameOf(back)}
          </Button>
        )}
        <DialogTitle className="font-mono">{nameOf(current)}</DialogTitle>
        <DialogDescription>{TITLE[current.kind]}</DialogDescription>
        <DocumentViewSwitch value={view} onChange={setView} />
      </DialogHeader>
      <DialogBody key={view}>
        {current.kind === "skill" ? <SkillViewer name={current.name} layout={SkillViewerLayout.Modal} view={view} canEdit={operator} onNavigate={closeInspect} onRenamed={closeInspect} /> : current.kind === "tool" ? <ToolBody name={current.name} view={view} /> : <McpBody id={current.id} view={view} />}
      </DialogBody>
      <DialogFooter showCloseButton />
    </DialogContent>
  );
}
