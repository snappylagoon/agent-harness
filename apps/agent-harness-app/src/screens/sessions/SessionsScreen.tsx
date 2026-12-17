import { useQuery } from "@tanstack/react-query";
import { listAllSessions } from "../../features/sessions/ListAll";
import { PlusIcon, SearchIcon, Trash2Icon, Undo2Icon } from "lucide-react";
import { useMemo, useState } from "react";

import { LoadNotice } from "@/components/LoadNotice";
import { ProblemAlert } from "@/components/ProblemAlert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@/components/ui/item";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useClient } from "../../client/ClientProvider";
import { loadState } from "../../client/LoadState";
import { keys } from "../../client/Query";
import { ModelText } from "../../features/models/AiIcon";
import { MODEL_LABEL } from "../../features/chat/Settings";
import { useSessionActions } from "../../features/sessions/Actions";
import { isArchived } from "../../features/sessions/Edit";
import { DeleteSessionDialog } from "../../features/sessions/SessionDialogs";
import { messageOf } from "../../lib/Errors";
import { formatRelative } from "../../lib/Format";
import { Link, pathFor } from "../../router/Router";
import { NewSessionDialog } from "./NewSessionDialog";
import { SESSION_ROUTE } from "./paths";

// All sessions (`/sessions/all`): the sessions of the caller, newest activity first, with a filter box, a delete per row and the new-session
// dialog (agent, model, title). The sidebar's "Sessions" is the new-session landing; this list is one link away from it.

type Row = { readonly id: string; readonly title: string | null; readonly agentRef: string; readonly state: string; readonly updatedAt: string; readonly labels: Readonly<Record<string, string>> };

/** The rows that match every word of `search` in the title, id, model or a label value. */
export function filterSessions<T extends Row>(rows: readonly T[], search: string): T[] {
  const words = search.toLowerCase().split(/\s+/).filter((word) => word !== "");
  if (words.length === 0) {
    return [...rows];
  }
  return rows.filter((row) => {
    const haystack = [row.title ?? "", row.agentRef, row.id, ...Object.values(row.labels)].join("\n").toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
}

const titleOf = (row: Row): string => row.title ?? "Untitled session";

export function SessionsScreen() {
  const client = useClient();
  const actions = useSessionActions();
  const [search, setSearch] = useState("");
  const [creating, setCreating] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [deleting, setDeleting] = useState<Row | null>(null);
  const list = useQuery({ queryKey: keys.sessions.list(), queryFn: () => listAllSessions(client, {}) });
  const rows = useMemo(() => filterSessions((list.data ?? []).filter((row) => showArchived || !isArchived(row)), search), [list.data, search, showArchived]);
  return (
    <div className="flex flex-col gap-4">
      <header className="flex items-center gap-3">
        <h2 className="text-lg font-semibold">All sessions</h2>
        <InputGroup className="max-w-md flex-1">
          <InputGroupAddon>
            <SearchIcon />
          </InputGroupAddon>
          <InputGroupInput type="search" aria-label="Search sessions" placeholder="Search by title or model" value={search} onChange={(event) => setSearch(event.target.value)} />
        </InputGroup>
        <div className="ml-auto flex items-center gap-2 text-sm">
          <Switch aria-label="Show archived" checked={showArchived} onCheckedChange={setShowArchived} />
          <span aria-hidden="true">Show archived</span>
        </div>
        <Button type="button" onClick={() => setCreating(true)}>
          <PlusIcon data-icon="inline-start" />
          New session
        </Button>
      </header>

      <LoadNotice
        state={loadState(list)}
        error={list.error}
        emptyNow={rows.length === 0}
        loading={
          <div className="flex flex-col gap-2" aria-label="Loading sessions" role="status">
            {[0, 1, 2].map((index) => (
              <Skeleton key={index} className="h-14 w-full" />
            ))}
          </div>
        }
        empty={
          <Empty className="border">
            <EmptyHeader>
              <EmptyTitle>{search === "" ? "No sessions yet" : "No session matches"}</EmptyTitle>
              <EmptyDescription>{search === "" ? "Create one to start." : "Try other words, or clear the search."}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        }
      />

      <ItemGroup className="gap-2">
        {rows.map((row) => (
          <Item key={row.id} role="listitem" variant="outline" size="sm">
            <ItemContent>
              <ItemTitle>
                <Link to={pathFor(SESSION_ROUTE, { id: row.id })} className="hover:underline">
                  {titleOf(row)}
                </Link>
                <Badge variant="secondary">{isArchived(row) ? "archived" : row.state}</Badge>
              </ItemTitle>
              <ItemDescription>
                {row.agentRef}
                {row.labels[MODEL_LABEL] === undefined ? null : <> / <ModelText address={row.labels[MODEL_LABEL]} className="align-middle" /></>} /{" "}
                <time dateTime={row.updatedAt} title={new Date(row.updatedAt).toLocaleString()}>
                  {formatRelative(row.updatedAt)}
                </time>
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              {isArchived(row) ? (
                <Button type="button" variant="ghost" size="icon-sm" aria-label={`Restore ${titleOf(row)}`} onClick={() => actions.restore.mutate(row.id)}>
                  <Undo2Icon />
                </Button>
              ) : null}
              <Button type="button" variant="ghost" size="icon-sm" aria-label={`Delete ${titleOf(row)}`} onClick={() => setDeleting(row)}>
                <Trash2Icon />
              </Button>
            </ItemActions>
          </Item>
        ))}
      </ItemGroup>

      <DeleteSessionDialog session={deleting} onClose={() => setDeleting(null)} onConfirm={(session) => actions.remove.mutate(session.id)} />

      {creating ? <NewSessionDialog onClose={() => setCreating(false)} /> : null}
    </div>
  );
}
