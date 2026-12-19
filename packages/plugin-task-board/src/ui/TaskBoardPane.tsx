import { createElement, useCallback, useEffect, useState } from "react";
import { defineUiModule } from "@agent-harness/ui-sdk";
import type { UiPluginApi } from "@agent-harness/ui-sdk";

const STATES = ["open", "in_progress", "in_review", "closed"] as const;
type TaskState = (typeof STATES)[number];

const STATE_LABEL: Record<TaskState, string> = {
  open: "Open",
  in_progress: "In progress",
  in_review: "In review",
  closed: "Closed",
};

interface IssueRecord {
  readonly id: string;
  readonly number: number;
  readonly title: string;
  readonly body: string;
  readonly state: TaskState;
  readonly updatedAt?: string;
  readonly updated_at?: string;
}

interface IssueLinkRecord {
  readonly role: string;
  readonly sessionId?: string;
  readonly session_id?: string;
  readonly turnId?: string;
  readonly turn_id?: string;
}

interface IssueItem {
  readonly issue: IssueRecord;
  readonly labels?: readonly string[];
  readonly links?: readonly IssueLinkRecord[];
}

interface IssuesClient {
  list(input: Record<string, unknown>): Promise<{ readonly items?: readonly IssueItem[] } | readonly IssueItem[]>;
  create(input: Record<string, unknown>): Promise<IssueItem>;
  update(input: Record<string, unknown>): Promise<IssueItem>;
  comment(input: Record<string, unknown>): Promise<unknown>;
}

const issuesClientOf = (api: UiPluginApi): IssuesClient | null => {
  const ns = (api.client as Record<string, unknown>)["issues"];
  return typeof ns === "object" && ns !== null ? (ns as IssuesClient) : null;
};

function TaskBoardView({ api }: { readonly api: UiPluginApi }) {
  const projectId = api.pane?.projectId ?? null;
  const [items, setItems] = useState<readonly IssueItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<"board" | "list">(() => (api.store.get("view") === "list" ? "list" : "board"));
  const [newTitle, setNewTitle] = useState("");
  const [selected, setSelected] = useState<IssueItem | null>(null);
  const [commentText, setCommentText] = useState("");

  const refresh = useCallback(async () => {
    const client = issuesClientOf(api);
    if (client === null || projectId === null) {
      setItems([]);
      setLoading(false);
      return;
    }
    try {
      const res = await client.list({ projectId });
      const list: readonly IssueItem[] = Array.isArray(res)
        ? res
        : ((res as { readonly items?: readonly IssueItem[] } | null | undefined)?.items ?? []);
      setItems(list);
      setError(null);
      const openCount = list.filter((entry) => entry.issue.state !== "closed").length;
      api.pane?.setTitle(openCount > 0 ? `Tasks (${openCount})` : "Tasks");
    } catch (thrown) {
      setError(thrown instanceof Error ? thrown.message : String(thrown));
    } finally {
      setLoading(false);
    }
  }, [api, projectId]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 15_000);
    return () => clearInterval(timer);
  }, [refresh]);

  const switchView = (next: "board" | "list") => {
    setView(next);
    api.store.set("view", next);
  };

  const handleCreate = async () => {
    const title = newTitle.trim();
    const client = issuesClientOf(api);
    if (title === "" || client === null || projectId === null) return;
    try {
      await client.create({ projectId, title });
      setNewTitle("");
      await refresh();
    } catch (thrown) {
      api.toast(thrown instanceof Error ? thrown.message : String(thrown), "error");
    }
  };

  const handleMove = async (entry: IssueItem, nextState: TaskState) => {
    const client = issuesClientOf(api);
    if (client === null) return;
    try {
      const expectedUpdatedAt = entry.issue.updatedAt ?? entry.issue.updated_at;
      await client.update({
        issueId: entry.issue.id,
        state: nextState,
        ...(nextState === "closed" ? { closeReason: "completed" } : {}),
        ...(expectedUpdatedAt === undefined ? {} : { expectedUpdatedAt }),
      });
      await refresh();
    } catch (thrown) {
      api.toast(thrown instanceof Error ? thrown.message : String(thrown), "error");
    }
  };

  const handleComment = async () => {
    const text = commentText.trim();
    const client = issuesClientOf(api);
    if (selected === null || text === "" || client === null) return;
    try {
      await client.comment({ issueId: selected.issue.id, text });
      setCommentText("");
      api.toast("Comment added");
      await refresh();
    } catch (thrown) {
      api.toast(thrown instanceof Error ? thrown.message : String(thrown), "error");
    }
  };

  if (projectId === null) {
    return (
      <div className="p-4 text-sm text-muted-foreground" data-task-board-empty="no-project">
        Select a project to view its Task Board.
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col gap-3 p-3 text-sm" data-task-board-plugin="true">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            onKeyDown={(e) => (e.key === "Enter" ? void handleCreate() : undefined)}
            placeholder="New task title…"
            className="h-8 rounded-md border bg-background px-2.5 text-sm"
            aria-label="New task title"
          />
          <button type="button" onClick={() => void handleCreate()} className="h-8 rounded-md border bg-primary px-3 text-xs font-medium text-primary-foreground">
            Add task
          </button>
        </div>
        <div className="flex items-center gap-1" role="tablist" aria-label="Task Board view">
          <button
            type="button"
            role="tab"
            aria-selected={view === "board"}
            onClick={() => switchView("board")}
            className={`h-8 rounded-md px-2.5 text-xs ${view === "board" ? "bg-accent font-medium" : "text-muted-foreground"}`}
          >
            Board
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === "list"}
            onClick={() => switchView("list")}
            className={`h-8 rounded-md px-2.5 text-xs ${view === "list" ? "bg-accent font-medium" : "text-muted-foreground"}`}
          >
            List
          </button>
        </div>
      </div>

      {error !== null ? (
        <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-2 text-xs text-destructive">
          {error}
        </div>
      ) : null}

      {loading ? (
        <div className="p-4 text-xs text-muted-foreground">Loading tasks…</div>
      ) : view === "board" ? (
        <div className="grid flex-1 grid-cols-4 gap-3 overflow-auto">
          {STATES.map((state) => {
            const col = items.filter((entry) => entry.issue.state === state);
            return (
              <section key={state} className="flex min-w-0 flex-col gap-2 rounded-lg border bg-muted/20 p-2" data-task-column={state}>
                <header className="flex items-center justify-between px-1 text-xs font-medium text-muted-foreground">
                  <span>{STATE_LABEL[state]}</span>
                  <span>{col.length}</span>
                </header>
                <div className="flex flex-col gap-2">
                  {col.map((entry) => {
                    const origin = entry.links?.find((link) => link.role === "origin");
                    const originSession = origin?.sessionId ?? origin?.session_id;
                    const originTurn = origin?.turnId ?? origin?.turn_id;
                    return (
                      <article
                        key={entry.issue.id}
                        className="rounded-md border bg-card p-2.5 shadow-xs"
                        data-task-card={entry.issue.number}
                      >
                        <button type="button" onClick={() => setSelected(entry)} className="w-full text-left font-medium hover:underline">
                          #{entry.issue.number} {entry.issue.title}
                        </button>
                        <div className="mt-2 flex flex-wrap items-center justify-between gap-1">
                          <select
                            aria-label={`State for task #${entry.issue.number}`}
                            value={entry.issue.state}
                            onChange={(e) => void handleMove(entry, e.target.value as TaskState)}
                            className="h-6 rounded border bg-background px-1 text-xs"
                          >
                            {STATES.map((opt) => (
                              <option key={opt} value={opt}>
                                {STATE_LABEL[opt]}
                              </option>
                            ))}
                          </select>
                          {originSession !== undefined && originTurn !== undefined && api.pane?.openAtTurn !== undefined ? (
                            <button
                              type="button"
                              onClick={() => api.pane?.openAtTurn?.(originSession, originTurn)}
                              className="text-xs text-muted-foreground hover:text-foreground hover:underline"
                            >
                              Origin turn
                            </button>
                          ) : null}
                        </div>
                      </article>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
      ) : (
        <div className="flex flex-1 flex-col divide-y overflow-auto rounded-lg border">
          {items.map((entry) => (
            <div key={entry.issue.id} className="flex items-center justify-between gap-3 px-3 py-2" data-task-row={entry.issue.number}>
              <button type="button" onClick={() => setSelected(entry)} className="truncate text-left font-medium hover:underline">
                #{entry.issue.number} {entry.issue.title}
              </button>
              <select
                aria-label={`State for task #${entry.issue.number}`}
                value={entry.issue.state}
                onChange={(e) => void handleMove(entry, e.target.value as TaskState)}
                className="h-7 rounded border bg-background px-2 text-xs"
              >
                {STATES.map((opt) => (
                  <option key={opt} value={opt}>
                    {STATE_LABEL[opt]}
                  </option>
                ))}
              </select>
            </div>
          ))}
        </div>
      )}

      {selected !== null ? (
        <div className="rounded-lg border bg-card p-3" data-task-detail={selected.issue.number}>
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-medium">
              #{selected.issue.number} {selected.issue.title}
            </h3>
            <button type="button" onClick={() => setSelected(null)} className="text-xs text-muted-foreground hover:text-foreground">
              Close
            </button>
          </div>
          {selected.issue.body !== "" ? <p className="mt-1 whitespace-pre-wrap text-xs text-muted-foreground">{selected.issue.body}</p> : null}
          <div className="mt-2 flex gap-2">
            <input
              type="text"
              value={commentText}
              onChange={(e) => setCommentText(e.target.value)}
              placeholder="Add comment…"
              className="h-8 flex-1 rounded border bg-background px-2 text-xs"
            />
            <button type="button" onClick={() => void handleComment()} className="h-8 rounded border px-2.5 text-xs">
              Comment
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export default defineUiModule((api) => createElement(TaskBoardView, { api }));
