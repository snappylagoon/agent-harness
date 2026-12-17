import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { NativeSelect } from "@/components/ui/native-select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { hashParam } from "../../lib/Hash";
import { formatTokens } from "../../lib/Format";
import { ESTIMATE_NOTE, toolsTotal } from "../tokens/Tokens";
import { notifyError } from "../../lib/Toast";
import { serverLabel } from "../chat/Adapter";
import { useToolList } from "../chat/Menus";
import type { ToolItem } from "../chat/PickerEntries";
import { inspect } from "../inspect/Inspect";
import { InspectLink } from "../inspect/InspectLink";
import { CollectionCard, CollectionGrid } from "./CollectionGrid";
import { matchesSearch, toolServerTotals } from "./Collection";
import { CollectionToolbar, FilterGroup, useCollectionView } from "./CollectionToolbar";
import { LoadingToggle } from "./LoadingToggle";
import { scopeBadge, toolLinkLabel } from "./ScriptBadges";
import { ScrollPages } from "./ScrollPages";
import { ToolGroupEditorDialog } from "./ToolGroupEditorDialog";
import type { GroupDraft } from "./ToolGroupEditor";
import { groupTools } from "./ToolGroups";
import { ToolGroupsView } from "./ToolGroupsView";

// The Tools tab of the settings screen: the catalogue of the tools the agent can call, read-only, in the layout of the other collections (title and search,
// list or grid and refresh, then the filters). Whether a tool reads or writes, and whether it is on, is what the engine says; the tools are not changed here. What can be changed
// are the custom tool groups (docs/TOOL_GROUPS.md): a switcher narrows the list to one group, the list is drawn as one section per group, and New group, Edit and Delete
// make and change the custom ones (ToolGroupEditorDialog, ToolGroupsView).

type Access = "all" | "read" | "write";
const ACCESS_FILTER: readonly { readonly value: Access; readonly label: string }[] = [
  { value: "all", label: "All" },
  { value: "read", label: "Read" },
  { value: "write", label: "Write" },
];

/** Under a tool's description: the skills that name it (read lazily from `tools.get`, the query the inspect dialog shares); nothing while loading, on an error or for none. */
function ToolDetail({ tool }: { tool: ToolItem }) {
  const client = useClient();
  const detail = useQuery({ queryKey: keys.commands.tool(tool.name), queryFn: async () => (await client.tools.get({ name: tool.name })).tool, retry: false });
  const skills = detail.data?.usedBySkills ?? [];
  const linked = toolLinkLabel(tool);
  return (
    <>
      {linked === null ? null : (
        <span className="mt-1 flex flex-wrap items-center gap-1 text-xs" data-slot="linked-skill">
          Linked skill:
          <InspectLink target={{ kind: "skill", name: linked }} what={linked}><code className="font-mono">{linked}</code></InspectLink>
        </span>
      )}
      {skills.length === 0 ? null : (
        <span className="mt-1 flex flex-wrap items-center gap-1 text-xs" data-slot="used-by-skills">
          Used by skills:
          {skills.map((skill) => (
            <InspectLink key={skill} target={{ kind: "skill", name: skill }} what={skill}><code className="font-mono">{skill}</code></InspectLink>
          ))}
        </span>
      )}
    </>
  );
}

function Badges({ tool }: { tool: ToolItem }) {
  return (
    <div className="flex gap-1">
      <Badge variant={tool.access === "write" ? "outline" : "secondary"}>{tool.access === "write" ? "write" : "read"}</Badge>
      {tool.enabled ? null : <Badge variant="outline">off</Badge>}
      {(() => {
        const scope = scopeBadge(tool.scope);
        return scope === null ? null : <Badge variant={scope.variant} title={scope.title} data-slot="script-scope">{scope.label}</Badge>;
      })()}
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
    <>
    <p className="mb-2 text-xs text-muted-foreground" title={ESTIMATE_NOTE} data-slot="tool-totals">
      All {tools.length} {tools.length === 1 ? "tool" : "tools"} shown: <span className="tabular-nums">~{formatTokens(toolsTotal(tools))} tokens</span> in every request. These counts are estimates.
    </p>
    <ul className="mb-3 flex flex-wrap gap-2 text-xs" aria-label="Tokens per server">
      {toolServerTotals(tools).map((row) => (
        <li key={row.server ?? ""} data-server={row.server ?? ""} className="flex items-center gap-2 rounded-md border px-2 py-1">
          <span className="font-medium">{serverLabel(row.server)}</span>{" "}
          <span className="tabular-nums text-muted-foreground">~{formatTokens(row.tokens)} tokens, {row.tools} {row.tools === 1 ? "tool" : "tools"}</span>
          {loadingOf(row.server) === undefined ? null : <LoadingToggle server={loadingOf(row.server)!} />}
        </li>
      ))}
    </ul>
    </>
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
          <TableHead className="text-right" title={ESTIMATE_NOTE}>Tokens (est.)</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {tools.map((tool) => (
          <TableRow key={tool.name} data-tool={tool.name} onActivate={() => inspect({ kind: "tool", name: tool.name })}>
            <TableCell className="align-top"><InspectLink target={{ kind: "tool", name: tool.name }} what={tool.name}><code className="font-mono text-xs">{tool.name}</code></InspectLink></TableCell>
            <TableCell className="align-top"><Badges tool={tool} /></TableCell>
            <TableCell className="align-top whitespace-normal text-muted-foreground">{tool.description}<ToolDetail tool={tool} /></TableCell>
            <TableCell className="align-top text-right tabular-nums text-muted-foreground" title={ESTIMATE_NOTE}>~{formatTokens(tool.tokens)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function ToolsGrid({ tools }: { tools: readonly ToolItem[] }) {
  return (
    <CollectionGrid minRem={16} aria-label="Tools grid">
      {tools.map((tool) => (
        <CollectionCard key={tool.name} data-tool={tool.name} onActivate={() => inspect({ kind: "tool", name: tool.name })}>
          <InspectLink target={{ kind: "tool", name: tool.name }} what={tool.name}><code className="font-mono text-xs font-medium break-all">{tool.name}</code></InspectLink>
          <Badges tool={tool} />
          <p className="text-sm text-muted-foreground">{tool.description}</p>
          <ToolDetail tool={tool} />
          <p className="text-xs tabular-nums text-muted-foreground" title={ESTIMATE_NOTE}>~{formatTokens(tool.tokens)} tokens</p>
        </CollectionCard>
      ))}
    </CollectionGrid>
  );
}

/** The ids of the groups a tool is listed under are what `tools.list` says; the groups themselves come from `tool_groups.list`. */
function useToolGroups() {
  const client = useClient();
  return useQuery({ queryKey: keys.commands.toolGroups, queryFn: async () => (await client.toolGroups.list({})).items, retry: false });
}

type GroupView = NonNullable<ReturnType<typeof useToolGroups>["data"]>[number];

const draftOf = (group: GroupView): GroupDraft => ({ id: group.id, name: group.name, description: group.description, members: group.members });

const ALL_GROUPS = "";

/** What the editor is doing for the tab: nothing, a new group, or the custom group with this id. */
type EditorTarget = { readonly kind: "none" } | { readonly kind: "new" } | { readonly kind: "edit"; readonly draft: GroupDraft };
const NO_EDITOR: EditorTarget = { kind: "none" };

export function ToolsTab() {
  const client = useClient();
  const queries = useQueryClient();
  const tools = useToolList(null, true);
  const groups = useToolGroups();
  const [search, setSearch] = useState(() => hashParam("search") ?? "");
  const [access, setAccess] = useState<Access>("all");
  const [group, setGroup] = useState(ALL_GROUPS);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [editor, setEditor] = useState<EditorTarget>(NO_EDITOR);
  const [removing, setRemoving] = useState<string | null>(null);
  const [view, setView] = useCollectionView("tools");
  const all = tools.data ?? [];
  const known = groups.data ?? [];
  // a group that is gone (deleted here or elsewhere) leaves the All view
  const selected = known.some((one) => one.id === group) ? group : ALL_GROUPS;
  const filtered = all.filter((tool) => (access === "all" || tool.access === access) && matchesSearch(search, tool.name, tool.description));
  const narrowed = selected === ALL_GROUPS ? filtered : filtered.filter((tool) => tool.groups.includes(selected));
  // with a search or an access filter, a group with no tool left is not listed; without one, an empty group shows its note
  const filtering = search !== "" || access !== "all";
  const sections = groupTools(filtered, known, selected === ALL_GROUPS ? null : selected).filter((section) => !filtering || section.tools.length > 0);
  const grouped = groups.data !== undefined && known.length > 0;
  const draw = (visible: readonly ToolItem[]) => (view === "list" ? <ToolsTable tools={visible} /> : <ToolsGrid tools={visible} />);
  const remove = useMutation({
    mutationFn: (id: string) => client.toolGroups.delete({ groupId: id }),
    onSuccess: () => {
      setRemoving(null);
      void queries.invalidateQueries({ queryKey: keys.commands.toolGroups });
      void queries.invalidateQueries({ queryKey: keys.commands.toolsAll });
    },
    onError: (error) => {
      setRemoving(null);
      notifyError(error);
    },
  });
  const editing = editor.kind === "edit" ? (known.find((one) => one.id === editor.draft.id) ?? null) : null;
  const closeEditor = useCallback(() => setEditor(NO_EDITOR), []);
  const toggle = (id: string): void =>
    setCollapsed((now) => {
      const next = new Set(now);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const doomed = known.find((one) => one.id === removing);
  return (
    <section aria-label="Tool catalogue">
      <CollectionToolbar
        noun="tools"
        search={search}
        onSearch={setSearch}
        view={view}
        onView={setView}
        newLabel="New group"
        onNew={() => setEditor({ kind: "new" })}
        onRefresh={() => {
          void queries.invalidateQueries({ queryKey: keys.commands.tools(null) });
          void queries.invalidateQueries({ queryKey: keys.commands.toolGroups });
        }}
        refreshing={tools.isFetching}
        filters={
          <>
            <FilterGroup label="Access" options={ACCESS_FILTER} value={access} onChange={setAccess} />
            {grouped ? (
              <NativeSelect size="sm" aria-label="Group" title="Show the tools of one group" value={selected} onChange={(event) => setGroup(event.target.value)}>
                <option value={ALL_GROUPS}>All groups</option>
                {[...groupTools([], known)].map((one) => <option key={one.id} value={one.id}>{one.name}</option>)}
              </NativeSelect>
            ) : null}
          </>
        }
      />
      {tools.isError ? <ProblemAlert message={messageOf(tools.error)} /> : null}
      {tools.data === undefined ? null : all.length === 0 ? (
        <p className="text-sm text-muted-foreground">No tool is registered.</p>
      ) : narrowed.length === 0 && (filtering || !grouped) ? (
        <p className="text-sm text-muted-foreground">No tool matches.</p>
      ) : (
        <>
        <ServerTotals tools={narrowed} />
        {grouped ? (
          <ToolGroupsView sections={sections} collapsed={collapsed} onToggle={toggle} onEdit={(id) => setEditor({ kind: "edit", draft: draftOf(known.find((one) => one.id === id)!) })} onDelete={setRemoving} resetKey={`${search}|${access}|${selected}`}>
            {draw}
          </ToolGroupsView>
        ) : (
          <ScrollPages items={narrowed} resetKey={`${search}|${access}`}>{draw}</ScrollPages>
        )}
        </>
      )}
      {editor.kind === "none" ? null : (
        <ToolGroupEditorDialog initial={editor.kind === "edit" ? editor.draft : null} current={editing === null ? null : draftOf(editing)} tools={all.map((tool) => tool.name)} onClose={closeEditor} />
      )}
      <AlertDialog open={doomed !== undefined} onOpenChange={(open) => (open ? undefined : setRemoving(null))}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete the group {doomed?.name}?</AlertDialogTitle>
            <AlertDialogDescription>The group goes; the tools it names are untouched.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" disabled={remove.isPending} onClick={() => (doomed === undefined ? undefined : remove.mutate(doomed.id))}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
