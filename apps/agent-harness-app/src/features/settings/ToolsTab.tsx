import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { formatTokens } from "../../lib/Format";
import { serverLabel } from "../chat/Adapter";
import { useToolList } from "../chat/Menus";
import type { ToolItem } from "../chat/PickerEntries";
import { InspectLink } from "../inspect/InspectLink";
import { matchesSearch, toolServerTotals } from "./Collection";
import { CollectionToolbar, FilterGroup, useCollectionView } from "./CollectionToolbar";
import { LoadingToggle } from "./LoadingToggle";
import { ScrollPages } from "./ScrollPages";

// The Tools tab of the settings screen: the catalogue of the tools the agent can call, read-only, in the layout of the other collections (title and search,
// list or grid and refresh, then the filters). Whether a tool reads or writes, and whether it is on, is what the engine says; nothing is changed here.

type Access = "all" | "read" | "write";
const ACCESS_FILTER: readonly { readonly value: Access; readonly label: string }[] = [
  { value: "all", label: "All" },
  { value: "read", label: "Read" },
  { value: "write", label: "Write" },
];

function Badges({ tool }: { tool: ToolItem }) {
  return (
    <div className="flex gap-1">
      <Badge variant={tool.access === "write" ? "outline" : "secondary"}>{tool.access === "write" ? "write" : "read"}</Badge>
      {tool.enabled ? null : <Badge variant="outline">off</Badge>}
    </div>
  );
}

/** What each server's tool definitions add to every request, as the host estimates it: the cost of keeping a server on. */
function ServerTotals({ tools }: { tools: readonly ToolItem[] }) {
  const client = useClient();
  // the toggle needs the servers list (the config admin scope): without it the strip is only the figures
  const servers = useQuery({ queryKey: keys.mcp.servers, queryFn: async () => (await client.mcp.servers.list({})).items, retry: false });
  const loadingOf = (id: string | null) => (id === null ? undefined : servers.data?.find((one) => one.id === id));
  return (
    <ul className="mb-3 flex flex-wrap gap-2 text-xs" aria-label="Tokens per server">
      {toolServerTotals(tools).map((row) => (
        <li key={row.server ?? ""} data-server={row.server ?? ""} className="flex items-center gap-2 rounded-md border px-2 py-1">
          <span className="font-medium">{serverLabel(row.server)}</span>{" "}
          <span className="tabular-nums text-muted-foreground">~{formatTokens(row.tokens)} tokens, {row.tools} {row.tools === 1 ? "tool" : "tools"}</span>
          {loadingOf(row.server) === undefined ? null : <LoadingToggle server={loadingOf(row.server)!} />}
        </li>
      ))}
    </ul>
  );
}

function ToolsTable({ tools }: { tools: readonly ToolItem[] }) {
  return (
    <Table aria-label="Tools list">
      <TableHeader>
        <TableRow>
          <TableHead>Tool</TableHead>
          <TableHead>Access</TableHead>
          <TableHead>Description</TableHead>
          <TableHead className="text-right">Tokens</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {tools.map((tool) => (
          <TableRow key={tool.name} data-tool={tool.name}>
            <TableCell className="align-top"><InspectLink target={{ kind: "tool", name: tool.name }} what={tool.name}><code className="font-mono text-xs">{tool.name}</code></InspectLink></TableCell>
            <TableCell className="align-top"><Badges tool={tool} /></TableCell>
            <TableCell className="align-top whitespace-normal text-muted-foreground">{tool.description}</TableCell>
            <TableCell className="align-top text-right tabular-nums text-muted-foreground">~{formatTokens(tool.tokens)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function ToolsGrid({ tools }: { tools: readonly ToolItem[] }) {
  return (
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(16rem,1fr))] gap-3" aria-label="Tools grid">
      {tools.map((tool) => (
        <li key={tool.name} className="flex flex-col gap-2 rounded-md border p-3" data-tool={tool.name}>
          <InspectLink target={{ kind: "tool", name: tool.name }} what={tool.name}><code className="font-mono text-xs font-medium break-all">{tool.name}</code></InspectLink>
          <Badges tool={tool} />
          <p className="text-sm text-muted-foreground">{tool.description}</p>
          <p className="text-xs tabular-nums text-muted-foreground">~{formatTokens(tool.tokens)} tokens</p>
        </li>
      ))}
    </ul>
  );
}

export function ToolsTab() {
  const queries = useQueryClient();
  const tools = useToolList(null, true);
  const [search, setSearch] = useState("");
  const [access, setAccess] = useState<Access>("all");
  const [view, setView] = useCollectionView("tools");
  const all = tools.data ?? [];
  const shown = all.filter((tool) => (access === "all" || tool.access === access) && matchesSearch(search, tool.name, tool.description));
  return (
    <section aria-label="Tool catalogue">
      <CollectionToolbar
        noun="tools"
        search={search}
        onSearch={setSearch}
        view={view}
        onView={setView}
        onRefresh={() => void queries.invalidateQueries({ queryKey: keys.commands.tools(null) })}
        refreshing={tools.isFetching}
        filters={<FilterGroup label="Access" options={ACCESS_FILTER} value={access} onChange={setAccess} />}
      />
      {tools.isError ? <ProblemAlert message={messageOf(tools.error)} /> : null}
      {tools.data === undefined ? null : all.length === 0 ? (
        <p className="text-sm text-muted-foreground">No tool is registered.</p>
      ) : shown.length === 0 ? (
        <p className="text-sm text-muted-foreground">No tool matches.</p>
      ) : (
        <>
        <ServerTotals tools={shown} />
        <ScrollPages items={shown} resetKey={`${search}|${access}`}>
          {(visible) => (view === "list" ? <ToolsTable tools={visible} /> : <ToolsGrid tools={visible} />)}
        </ScrollPages>
        </>
      )}
    </section>
  );
}
