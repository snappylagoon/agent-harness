import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useSessionActivity } from "../activity/useActivity";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { openSubAgentOnDock } from "../layout/useDockKeys";
import { type SubagentItem } from "../sidebar/Agents";
import { isArchived } from "../sessions/Edit";
import { agentLabel } from "../subagents/Rows";
import { StateBadge } from "../subagents/StateBadge";
import { useSubagents } from "../subagents/useSubagents";
import { CheckoutSummary, projectRootCheckout, useProjectBranchList, useProjectWorkspaceList, workspaceCheckout, workspacesBySession, type Checkout, type ProjectWorkspaceList } from "./ProjectCheckouts";

type Workspace = ProjectWorkspaceList["items"][number];
const PAGE_SIZE = 25;

function ChildCheckout({ childId, projectId, workspace, items, root }: { readonly childId: string; readonly projectId: string; readonly workspace: Workspace | undefined; readonly items: readonly Workspace[]; readonly root: Checkout }) {
  const client = useClient();
  const binding = useQuery({
    queryKey: keys.sessions.project(childId),
    queryFn: () => client.sessions.project.get({ sessionId: childId }),
    enabled: workspace === undefined,
    retry: false,
  });
  if (workspace !== undefined) return <CheckoutSummary checkout={workspaceCheckout(workspace.name, workspace)} />;
  if (binding.isPending) return <span className="text-xs text-muted-foreground">Loading checkout</span>;
  if (binding.isError) return <span className="text-xs text-muted-foreground">Checkout unavailable</span>;
  if (binding.data.project?.id !== projectId) return <span className="text-xs text-muted-foreground">{binding.data.project?.name ?? "No project"}</span>;
  const name = binding.data.workspace;
  if (name !== null) return <CheckoutSummary checkout={workspaceCheckout(name, items.find((item) => item.name === name))} />;
  return <CheckoutSummary checkout={{ ...root, workspace: "Project root" }} />;
}

function ChildSessionLabel({ item }: { readonly item: SubagentItem }) {
  const name = item.title || agentLabel(item.agentRef);
  return (
    <>
      <button type="button" title={name} className="block max-w-48 truncate text-left font-medium hover:underline" onClick={() => openSubAgentOnDock(item.id)}>{name}</button>
      {item.task === "" || item.task === name ? null : <span className="block max-w-48 truncate text-xs text-muted-foreground" title={item.task}>{item.task}</span>}
    </>
  );
}

export function ChildSessionsTable({ projectId, sessionId }: { readonly projectId: string; readonly sessionId: string }) {
  const [limit, setLimit] = useState(PAGE_SIZE);
  const children = useSubagents({ sessionId });
  const activity = useSessionActivity();
  const inventory = useProjectWorkspaceList(projectId);
  const branches = useProjectBranchList(projectId).data;
  if (children.isPending) return <p role="status" className="p-3 text-sm text-muted-foreground">Loading child sessions</p>;
  if (children.isError && children.data === undefined) return <div role="alert" className="flex items-center justify-between gap-2 p-3 text-sm">Could not load child sessions.<Button variant="outline" size="sm" onClick={() => void children.refetch()}>Retry</Button></div>;
  const rows = children.data ?? [];
  if (rows.length === 0) return <p className="p-3 text-sm text-muted-foreground">This session has no child sessions.</p>;
  const items = inventory.data?.items ?? [];
  const bound = workspacesBySession(items);
  const root = projectRootCheckout(branches, inventory.data?.external ?? []);
  return (
    <>
      <Table aria-label="Child sessions">
        <TableHeader><TableRow><TableHead>Session</TableHead><TableHead>Status</TableHead><TableHead>Checkout</TableHead></TableRow></TableHeader>
        <TableBody>
          {rows.slice(0, limit).map((child) => (
            <TableRow key={child.id}>
              <TableCell><ChildSessionLabel item={child} /></TableCell>
              <TableCell>{isArchived(child) ? <span className="text-xs text-muted-foreground">Archived</span> : <StateBadge view={{ state: child.agentState, cause: child.agentStateCause }} activity={activity.get(child.id)} />}</TableCell>
              <TableCell className="min-w-32 max-w-64">
                {inventory.isPending ? null : <ChildCheckout childId={child.id} projectId={projectId} workspace={bound.get(child.id)} items={items} root={root} />}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {rows.length > limit ? <Button type="button" variant="ghost" onClick={() => setLimit((count) => count + PAGE_SIZE)}>Show more child sessions</Button> : null}
    </>
  );
}
