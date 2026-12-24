import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDownIcon, ChevronRightIcon, ChevronsDownUpIcon, LinkIcon, MoreHorizontalIcon, RefreshCwIcon, SearchIcon } from "lucide-react";
import { Tip } from "../sidebar/Tip";
import { PathKind, fileIconFor } from "../kinds/KindIcons";
import type { KeyboardEvent } from "react";
import { useEffect, useReducer, useRef, useState } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "cn";

import type { MethodResult } from "@agent-harness/client-sdk";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { openFile as openFileTab } from "./OpenFile";
import { emptyRootsText, rootLabel } from "./RootLabels";
import type { TaskFolderInfo } from "./RootLabels";
import { FileTreeEventKind, RowKind, TreeKey, fileTreeReducer, initialFileTree, keyAction, pendingFolders, visibleRows } from "./FileTreeState";
import type { FileEntry, TreeRow } from "./FileTreeState";


const INDENT = 20;
const CACHE_MS = 30_000;
const ROW = "flex h-7 w-full min-w-0 items-center gap-1 rounded-md pr-2 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring aria-selected:bg-accent aria-selected:text-accent-foreground";

type Root = { readonly name: string; readonly path: string; readonly kind?: "project" | "repo" | "granted" | undefined; readonly branch?: string | null | undefined };
const labelOf = rootLabel;
const NO_ROOTS: readonly Root[] = [];

type TreeAnswer = MethodResult<"files.tree">;

export const rootsOf = (answer: TreeAnswer): readonly Root[] => ("roots" in answer ? answer.roots : NO_ROOTS);

export const entriesOf = (answer: TreeAnswer): { readonly entries: readonly FileEntry[]; readonly truncated: boolean } => ("entries" in answer ? { entries: answer.entries, truncated: answer.truncated } : { entries: [], truncated: false });

export const taskFolderOf = (answer: TreeAnswer): TaskFolderInfo | undefined => ("roots" in answer ? answer.taskFolder : undefined);

export function FileExplorer({ projectId, sessionId }: { readonly projectId: string; readonly sessionId?: string }) {
  const client = useClient();
  const queries = useQueryClient();
  const [state, dispatch] = useReducer(fileTreeReducer, initialFileTree);
  const [searching, setSearching] = useState(false);
  const inFlight = useRef(new Set<string>());
  const moved = useRef(false);

  const scope = sessionId === undefined ? {} : { sessionId };
  const roots = useQuery({ queryKey: keys.files.roots(projectId, sessionId ?? null), queryFn: () => client.files.tree({ projectId, ...scope }), retry: false });
  const list = roots.data === undefined ? NO_ROOTS : rootsOf(roots.data);
  const taskFolder = roots.data === undefined ? undefined : taskFolderOf(roots.data);

  useEffect(() => {
    if (list.length > 0 && (state.root === null || !list.some((root) => root.path === state.root))) {
      dispatch({ type: FileTreeEventKind.SelectRoot, root: list[0]!.path });
    }
  }, [list, state.root]);

  useEffect(() => {
    const root = state.root;
    if (root === null) {
      return;
    }
    for (const path of pendingFolders(state)) {
      const id = `${root}|${state.generation}|${path}`;
      if (inFlight.current.has(id)) {
        continue;
      }
      inFlight.current.add(id);
      const stamp = { root, generation: state.generation, path };
      queries
        .fetchQuery({
          queryKey: keys.files.folder(projectId, path, sessionId ?? null),
          staleTime: CACHE_MS,
          queryFn: () => client.files.tree({ projectId, ...scope, path }),
        })
        .then(
          (answer) => dispatch({ type: FileTreeEventKind.ChildrenLoaded, ...stamp, ...entriesOf(answer) }),
          (error: unknown) => dispatch({ type: FileTreeEventKind.ChildrenFailed, ...stamp, message: messageOf(error) }),
        )
        .finally(() => inFlight.current.delete(id));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, client, queries, projectId, sessionId]);

  const rows = visibleRows(state);
  const items = rows.filter((row) => row.kind !== RowKind.Status);
  const tabbable = items.some((row) => row.path === state.selected) ? state.selected : (items[0]?.path ?? null);

  useEffect(() => {
    if (moved.current && state.selected !== null) {
      moved.current = false;
      document.querySelector<HTMLElement>(`[role="treeitem"][data-path="${CSS.escape(state.selected)}"]`)?.focus();
    }
  }, [state.selected]);

  const openFile = (path: string): void => openFileTab(projectId, path, sessionId);

  const refresh = (): void => {
    void queries.invalidateQueries({ queryKey: keys.files.treeOf(projectId), refetchType: "none" });
    void queries.invalidateQueries({ queryKey: keys.files.viewOf(projectId), refetchType: "none" });
    void roots.refetch();
    dispatch({ type: FileTreeEventKind.Refresh });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    const from = (event.target as HTMLElement).closest<HTMLElement>('[role="treeitem"]')?.dataset["path"] ?? state.selected ?? tabbable;
    const row = rows.find((one) => one.kind === RowKind.File && one.path === from);
    if (event.key === TreeKey.Enter && row !== undefined) {
      event.preventDefault();
      dispatch({ type: FileTreeEventKind.Select, path: row.path });
      openFile(row.path);
      return;
    }
    const action = keyAction(rows, from, event.key);
    if (action !== null) {
      event.preventDefault();
      moved.current = true;
      dispatch(action);
    }
  };
  const copyPath = (): void => void navigator.clipboard?.writeText(state.selected ?? state.root ?? "");

  const current = list.find((root) => root.path === state.root);
  const rootName = current === undefined ? "" : labelOf(current);

  return (
    <div data-slot="file-explorer" className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-(--chrome-height) shrink-0 items-center gap-0.5 px-1">
        <DropdownMenu>
          <Tip label={state.root ?? "No folder"}>
            <DropdownMenuTrigger
              render={<Button type="button" variant="ghost" size="sm" className="h-(--chrome-control-height) min-w-0 flex-1 justify-start gap-1 px-2 font-medium" aria-label="Folder" disabled={list.length === 0} />}
            >
              <span className="min-w-0 truncate">{rootName === "" ? "No folder" : rootName}</span>
              <ChevronDownIcon className="shrink-0 opacity-60" />
            </DropdownMenuTrigger>
          </Tip>
          <DropdownMenuContent className="min-w-56">
            <DropdownMenuRadioGroup value={state.root ?? ""} onValueChange={(root) => dispatch({ type: FileTreeEventKind.SelectRoot, root })}>
              {list.map((root) => (
                <DropdownMenuRadioItem key={root.path} value={root.path} title={root.path}>
                  <span className="min-w-0 truncate">{labelOf(root)}</span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <IconButton label="Filter files" pressed={searching} onClick={() => { setSearching(!searching); dispatch({ type: FileTreeEventKind.Filter, text: "" }); }}>
          <SearchIcon />
        </IconButton>
        <IconButton label="Collapse all" onClick={() => dispatch({ type: FileTreeEventKind.CollapseAll })}>
          <ChevronsDownUpIcon />
        </IconButton>
        <IconButton label="Refresh" onClick={refresh}>
          <RefreshCwIcon />
        </IconButton>
        <DropdownMenu>
          <Tip label="More">
            <DropdownMenuTrigger render={<Button type="button" variant="ghost" size="icon-sm" className="size-(--chrome-control-height) shrink-0" aria-label="More" />}>
              <MoreHorizontalIcon />
            </DropdownMenuTrigger>
          </Tip>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={copyPath}>Copy path</DropdownMenuItem>
            <DropdownMenuCheckboxItem checked={state.showHidden} onCheckedChange={() => dispatch({ type: FileTreeEventKind.ToggleHidden })}>
              Show hidden files
            </DropdownMenuCheckboxItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {searching ? (
        <div className="shrink-0 px-1 pb-1">
          <Input autoFocus aria-label="Filter loaded names" placeholder="Filter loaded names" className="h-(--chrome-control-height)" value={state.filter} onChange={(event) => dispatch({ type: FileTreeEventKind.Filter, text: event.target.value })} />
        </div>
      ) : null}
      <ScrollArea fade data-slot="file-explorer-scroll" className="min-h-0 flex-1 px-1 pb-2">
        {roots.isError ? (
          <ProblemAlert message={messageOf(roots.error)} />
        ) : roots.isPending ? (
          <Skeleton className="h-6 w-full" aria-label="Loading the folders" />
        ) : list.length === 0 ? (
          <p className="px-2 py-3 text-sm text-muted-foreground">{emptyRootsText(taskFolder)}</p>
        ) : (
          <div role="tree" aria-label="Project files" onKeyDown={onKeyDown}>
            {rows.map((row) => (
              <Row key={`${row.kind}:${row.path}`} row={row} onOpen={openFile} selected={row.path === state.selected} tabbable={row.path === tabbable} dispatch={dispatch} />
            ))}
          </div>
        )}
      </ScrollArea>
    </div>
  );
}

function IconButton({ label, pressed, onClick, children }: { readonly label: string; readonly pressed?: boolean; readonly onClick: () => void; readonly children: React.ReactNode }) {
  return (
    <Tip label={label}>
      <Button type="button" variant="ghost" size="icon-sm" className="size-(--chrome-control-height) shrink-0" aria-label={label} {...(pressed === undefined ? {} : { "aria-pressed": pressed })} onClick={onClick}>
        {children}
      </Button>
    </Tip>
  );
}

type RowProps = { readonly row: TreeRow; readonly onOpen: (path: string) => void; readonly selected: boolean; readonly tabbable: boolean; readonly dispatch: (event: Parameters<typeof fileTreeReducer>[1]) => void };

function Row({ row, onOpen, selected, tabbable, dispatch }: RowProps) {
  const pad = { paddingLeft: row.depth * INDENT + 4 };
  if (row.kind === RowKind.Status) {
    return (
      <div role="treeitem" aria-level={row.depth + 1} aria-disabled="true" aria-selected={false} tabIndex={-1} data-status={row.status} style={pad} className="flex min-h-7 items-center gap-2 pr-2 text-sm text-muted-foreground">
        {row.status === "loading" ? (
          <>
            <Spinner className="size-3.5" />
            <span>Loading…</span>
          </>
        ) : row.status === "failed" ? (
          <>
            <span className="min-w-0 flex-1 truncate text-destructive" title={row.message}>{row.message}</span>
            <Button type="button" size="xs" variant="outline" onClick={() => dispatch({ type: FileTreeEventKind.Expand, path: row.path })}>Retry</Button>
          </>
        ) : row.status === "truncated" ? (
          <span>Only the first 1000 entries are shown.</span>
        ) : (
          <span className="italic">Empty folder</span>
        )}
      </div>
    );
  }
  const folder = row.kind === RowKind.Folder;
  const Icon = row.kind === RowKind.Folder ? fileIconFor(row.path, PathKind.Folder, row.open) : row.link ? LinkIcon : fileIconFor(row.path, PathKind.File);
  const toggle = (): void => dispatch(row.kind === RowKind.Folder && row.open ? { type: FileTreeEventKind.Collapse, path: row.path } : { type: FileTreeEventKind.Expand, path: row.path });
  return (
    <div
      role="treeitem"
      aria-level={row.depth + 1}
      aria-selected={selected}
      {...(row.kind === RowKind.Folder ? { "aria-expanded": row.open } : {})}
      tabIndex={tabbable ? 0 : -1}
      data-path={row.path}
      data-hidden={row.hidden ? "" : undefined}
      title={row.name}
      style={pad}
      className={cn(ROW, "cursor-default", row.hidden && "italic opacity-60")}
      onClick={() => {
        dispatch({ type: FileTreeEventKind.Select, path: row.path });
        if (folder) {
          toggle();
        }
      }}
      onDoubleClick={() => {
        if (!folder) {
          onOpen(row.path);
        }
      }}
    >
      <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">{folder ? row.open ? <ChevronDownIcon className="size-3.5" /> : <ChevronRightIcon className="size-3.5" /> : null}</span>
      <Icon className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate">{row.name}</span>
    </div>
  );
}
