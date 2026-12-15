import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { isAgentError } from "@agent-harness/client-sdk";

import { ProblemAlert } from "@/components/ProblemAlert";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { notifySuccess } from "../../lib/Toast";
import { matchesSearch } from "./Collection";
import { HistoryDialog } from "./HistoryDialog";
import type { HistoryRow } from "../history/History";
import { inspect } from "../inspect/Inspect";
import { InspectLink } from "../inspect/InspectLink";
import { CollectionCard, CollectionGrid } from "./CollectionGrid";
import { ScrollPages } from "./ScrollPages";
import { CollectionToolbar, useCollectionView } from "./CollectionToolbar";
import { LoadingToggle } from "./LoadingToggle";
import { STATUS, actionOf, canRemove, connectProblems, headersOf, originLabel, readOnlyTools } from "./Mcp";
import type { McpServer, McpTone } from "./Mcp";

// The MCP servers tab of the settings screen (docs/MCP.md): <search> <list or grid> <add a server>, then the servers the agent can use tools from, as a table
// or a grid. A server is shown by where it points, never by a header or a token; the token of a new server is the name of an environment variable on the
// engine's machine. What the engine refuses (plain http to another machine, a URL its policy does not allow, a server that does not answer) is shown as it says it.

const TONE: Readonly<Record<McpTone, string>> = {
  ok: "border-emerald-600 text-emerald-700 dark:border-emerald-400 dark:text-emerald-400",
  bad: "border-destructive text-destructive",
  busy: "border-amber-600 text-amber-700 dark:border-amber-400 dark:text-amber-400",
  idle: "text-muted-foreground",
};

type Act = (id: string, action: "connect" | "disconnect" | "remove" | "history") => void;

/** Why a snapshot of this server cannot be restored: a stdio server's command is never written back, and a redacted one lost its secrets. Null: it can. */
export function mcpRestoreBlock(server: Pick<McpServer, "transport">, row: Pick<HistoryRow, "redacted">): string | null {
  if (server.transport === "stdio") {
    return "A stdio server is not restored from History: its command is never written back.";
  }
  return row.redacted ? "Secrets were scrubbed from this snapshot, so it cannot be restored." : null;
}

export function StatusBadge({ server }: { server: McpServer }) {
  const state = STATUS[server.status];
  return (
    <Badge variant="outline" className={TONE[state.tone]} data-slot="mcp-status" data-status={server.status}>
      {server.status === "connecting" ? <Spinner className="mr-1 size-3" /> : null}
      {state.label}
    </Badge>
  );
}

function Tools({ server }: { server: McpServer }) {
  if (server.tools.length === 0) {
    return <span className="text-sm text-muted-foreground">No tools</span>;
  }
  return (
    <details className="text-sm">
      <summary className="cursor-pointer">
        {server.tools.length} {server.tools.length === 1 ? "tool" : "tools"} ({readOnlyTools(server)} read-only)
      </summary>
      <ul className="mt-2 flex flex-col gap-1" aria-label={`Tools of ${server.id}`}>
        {server.tools.map((tool) => (
          <li key={tool.name} className="flex flex-wrap items-baseline gap-2">
            <InspectLink target={{ kind: "tool", name: tool.name }} what={tool.name}><code className="text-xs">{tool.name}</code></InspectLink>
            <Badge variant="secondary">{tool.access}</Badge>
            {tool.description === "" ? null : <span className="text-muted-foreground">{tool.description}</span>}
          </li>
        ))}
      </ul>
    </details>
  );
}

/** Connect or disconnect, and Remove for a server added here (after a confirmation). */
function Actions({ server, busy, act }: { server: McpServer; busy: boolean; act: Act }) {
  const action = actionOf(server);
  return (
    <span className="flex items-center gap-2">
      <Button type="button" size="sm" variant={action === "connect" ? "default" : "outline"} disabled={busy} aria-label={`${action === "connect" ? "Connect" : "Disconnect"} ${server.id}`} onClick={() => act(server.id, action)}>
        {action === "connect" ? "Connect" : "Disconnect"}
      </Button>
      <Button type="button" size="sm" variant="ghost" aria-label={`History of ${server.id}`} onClick={() => act(server.id, "history")}>
        History
      </Button>
      {canRemove(server) ? (
        <AlertDialog>
          <AlertDialogTrigger render={<Button type="button" size="sm" variant="ghost" disabled={busy} aria-label={`Remove ${server.id}`} />}>Remove</AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Remove {server.id}?</AlertDialogTitle>
              <AlertDialogDescription>It is disconnected and forgotten: its tools are no longer offered. You can add it again later.</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Keep it</AlertDialogCancel>
              <AlertDialogAction onClick={() => act(server.id, "remove")}>Remove</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}
    </span>
  );
}

const Failure = ({ server }: { server: McpServer }) => (server.status === "failed" ? <p className="mt-1 text-sm text-destructive" role="alert">{server.error}</p> : null);

function ServersTable({ servers, acting, act }: { servers: readonly McpServer[]; acting: string | null; act: Act }) {
  return (
    <Table aria-label="MCP servers list">
      <TableHeader>
        <TableRow>
          <TableHead>Name</TableHead>
          <TableHead>Status</TableHead>
          <TableHead>Address</TableHead>
          <TableHead>Tools</TableHead>
          <TableHead className="text-right">Actions</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {servers.map((server) => (
          <TableRow key={server.id} data-server={server.id} data-status={server.status} onActivate={() => inspect({ kind: "mcp", id: server.id })}>
            <TableCell className="align-top">
              <div className="font-medium"><InspectLink target={{ kind: "mcp", id: server.id }} what={server.id}>{server.id}</InspectLink></div>
              <div className="mt-1 flex flex-wrap gap-1">
                <Badge variant="secondary">{server.transport}</Badge>
                <Badge variant="outline">{originLabel(server.origin)}</Badge>
              </div>
            </TableCell>
            <TableCell className="align-top">
              <StatusBadge server={server} />
              <Failure server={server} />
            </TableCell>
            <TableCell className="max-w-72 align-top font-mono text-xs break-all whitespace-normal text-muted-foreground">{server.target}</TableCell>
            <TableCell className="align-top whitespace-normal"><Tools server={server} /><div className="mt-1"><LoadingToggle server={server} /></div></TableCell>
            <TableCell className="text-right align-top"><span className="inline-flex"><Actions server={server} busy={acting === server.id} act={act} /></span></TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function ServersGrid({ servers, acting, act }: { servers: readonly McpServer[]; acting: string | null; act: Act }) {
  return (
    <CollectionGrid minRem={18} aria-label="MCP servers grid">
      {servers.map((server) => (
        <CollectionCard key={server.id} data-server={server.id} data-status={server.status} onActivate={() => inspect({ kind: "mcp", id: server.id })}>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium"><InspectLink target={{ kind: "mcp", id: server.id }} what={server.id}>{server.id}</InspectLink></span>
            <StatusBadge server={server} />
          </div>
          <div className="flex flex-wrap gap-1">
            <Badge variant="secondary">{server.transport}</Badge>
            <Badge variant="outline">{originLabel(server.origin)}</Badge>
          </div>
          <p className="font-mono text-xs break-all text-muted-foreground">{server.target}</p>
          <Failure server={server} />
          <Tools server={server} />
          <div><LoadingToggle server={server} /></div>
          <div className="mt-auto pt-1"><Actions server={server} busy={acting === server.id} act={act} /></div>
        </CollectionCard>
      ))}
    </CollectionGrid>
  );
}

function ConnectForm({ onConnected, onSettled }: { onConnected: () => void; onSettled: () => void }) {
  const client = useClient();
  const [id, setId] = useState("");
  const [url, setUrl] = useState("");
  const [tokenEnv, setTokenEnv] = useState("");
  const [trust, setTrust] = useState(false);
  const [shown, setShown] = useState<readonly string[]>([]);
  const connect = useMutation({
    mutationFn: () => {
      const headers = headersOf(tokenEnv);
      return client.mcp.servers.connect({ serverId: id.trim(), url: url.trim(), ...(headers === undefined ? {} : { headers }), trustAnnotations: trust });
    },
    onSuccess: (server) => {
      notifySuccess(`Connected ${server.id}: ${server.tools.length} ${server.tools.length === 1 ? "tool" : "tools"}.`);
      setId("");
      setUrl("");
      setTokenEnv("");
      setTrust(false);
      onConnected();
    },
    // a server that did not answer is declared as failed: the list shows it, and the error here says why
    onSettled,
  });
  const submit = (): void => {
    const problems = connectProblems({ id, url, tokenEnv });
    setShown(problems);
    if (problems.length === 0) {
      connect.mutate();
    }
  };
  return (
    <section aria-label="Connect a server">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="mcp-id">Name</FieldLabel>
            <Input id="mcp-id" value={id} placeholder="docs" onChange={(event) => setId(event.target.value)} />
            <FieldDescription>Its tools are offered as name___tool.</FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="mcp-url">Address</FieldLabel>
            <Input id="mcp-url" value={url} placeholder="https://mcp.example.com/mcp" inputMode="url" onChange={(event) => setUrl(event.target.value)} />
          </Field>
          <Field>
            <FieldLabel htmlFor="mcp-token">Token (name of an environment variable)</FieldLabel>
            <Input id="mcp-token" value={tokenEnv} placeholder="GITHUB_TOKEN" autoComplete="off" onChange={(event) => setTokenEnv(event.target.value)} />
            <FieldDescription>Optional. The engine reads the variable when it connects: the token itself is never typed here or stored.</FieldDescription>
          </Field>
          <Field orientation="horizontal">
            <Switch id="mcp-trust" checked={trust} onCheckedChange={setTrust} aria-label="Trust read-only hints" />
            <FieldLabel htmlFor="mcp-trust">Run the tools the server marks read-only without asking</FieldLabel>
          </Field>
        </FieldGroup>
        {shown.length > 0 ? (
          <ul className="mt-3 text-sm text-destructive" role="alert">
            {shown.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        ) : null}
        {connect.isError ? <div className="mt-3"><ProblemAlert message={messageOf(connect.error)} /></div> : null}
        <Button type="submit" className="mt-3" disabled={connect.isPending}>
          {connect.isPending ? <Spinner className="mr-1 size-3.5" /> : null}
          Connect server
        </Button>
      </form>
    </section>
  );
}

/** A host with no `mcp-servers` plugin answers 501: the tab says what to add, not that something failed. */
const notConfigured = (error: unknown): boolean => isAgentError(error) && error.status === 501;

export function McpServers() {
  const client = useClient();
  const queries = useQueryClient();
  const [search, setSearch] = useState("");
  const [view, setView] = useCollectionView("mcp");
  const [adding, setAdding] = useState(false);
  const list = useQuery({
    queryKey: keys.mcp.servers,
    queryFn: async () => (await client.mcp.servers.list({})).items,
    retry: false,
    refetchInterval: (query) => (query.state.data?.some((server) => server.status === "connecting") === true ? 1500 : false),
  });
  const refresh = (): Promise<void> => queries.invalidateQueries({ queryKey: keys.mcp.servers });
  const [acting, setActing] = useState<string | null>(null);
  const run = useMutation({
    mutationFn: async (input: { id: string; action: "connect" | "disconnect" | "remove" }) => {
      setActing(input.id);
      if (input.action === "connect") {
        return await client.mcp.servers.connect({ serverId: input.id, trustAnnotations: false });
      }
      if (input.action === "disconnect") {
        return await client.mcp.servers.disconnect({ serverId: input.id });
      }
      return await client.mcp.servers.remove({ serverId: input.id });
    },
    onSettled: async () => {
      setActing(null);
      await refresh();
    },
  });
  const [history, setHistory] = useState<McpServer | null>(null);
  const act: Act = (id, action) => {
    if (action === "history") {
      setHistory(list.data?.find((server) => server.id === id) ?? null);
      return;
    }
    run.mutate({ id, action });
  };
  const unavailable = list.isError && notConfigured(list.error);
  const shown = (list.data ?? []).filter((server) => matchesSearch(search, server.id, server.target, server.transport, originLabel(server.origin), ...server.tools.map((tool) => tool.name)));
  return (
    <section aria-label="MCP servers">
      <CollectionToolbar
        noun="servers"
        search={search}
        onSearch={setSearch}
        view={view}
        onView={setView}
        newLabel="Add server"
        onNew={() => setAdding(true)}
        newDisabled={unavailable}
        newHint="This engine has no MCP plugin"
        onRefresh={() => void refresh()}
        refreshing={list.isFetching}
      />
      {list.isError ? (
        unavailable ? (
          <ProblemAlert title="MCP is not set up" message="This engine has no MCP plugin. Add an mcp-servers row to its plugins file (docs/MCP.md), then come back." />
        ) : (
          <ProblemAlert message={messageOf(list.error)} />
        )
      ) : null}
      {run.isError ? <ProblemAlert message={messageOf(run.error)} /> : null}
      {list.isPending ? <Spinner className="size-4" /> : null}
      {list.isSuccess ? (
        list.data.length === 0 ? (
          <p className="text-sm text-muted-foreground">No MCP server yet. Use Add server to connect one, or declare it in the plugins file.</p>
        ) : shown.length === 0 ? (
          <p className="text-sm text-muted-foreground">No server matches “{search.trim()}”.</p>
        ) : (
          <ScrollPages items={shown} resetKey={search}>
            {(visible) => (view === "list" ? <ServersTable servers={visible} acting={acting} act={act} /> : <ServersGrid servers={visible} acting={acting} act={act} />)}
          </ScrollPages>
        )
      ) : null}
      {history === null ? null : (
        <HistoryDialog
          kind="mcp_server"
          documentKey={history.id}
          title={`History of ${history.id}`}
          invalidate={[keys.mcp.servers]}
          disabledReason={(row) => mcpRestoreBlock(history, row)}
          onClose={() => setHistory(null)}
        />
      )}
      <Dialog open={adding} onOpenChange={setAdding}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Add an MCP server</DialogTitle>
            <DialogDescription>Connect a server by its address. Its tools are offered to the model as soon as it connects.</DialogDescription>
          </DialogHeader>
          <ConnectForm onConnected={() => setAdding(false)} onSettled={() => void refresh()} />
        </DialogContent>
      </Dialog>
    </section>
  );
}
