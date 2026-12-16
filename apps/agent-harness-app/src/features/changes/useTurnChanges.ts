import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect } from "react";

import type { MethodResult } from "@agent-harness/client-sdk";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { acquireSessionFeed } from "../chat/SessionFeeds";
import { conflictMessage } from "./Changes";
import type { TurnChanges } from "./Changes";

// The turns of a session and what each changed in its working folder (`sessions.turn_changes.list`), read once per session: the pane and every turn card
// share the query cache entry. It lives under `keys.sessions`, so the refresh of a turn that ended reads it again; `watch` (the pane) also holds the session's
// feed, whose changes include the host's `turn_changes` one, so a snapshot taken after the turn shows at once.

export type ChangesState = "loading" | "off" | "ready";
export type DiffAnswer = MethodResult<"sessions.turn_changes.diff">;
export type UndoAnswer = { readonly ok: true; readonly files: number } | { readonly ok: false; readonly message: string };

export type TurnChangesView = {
  readonly state: ChangesState;
  /** Newest first. */
  readonly turns: readonly TurnChanges[];
  /** Why there is nothing: the host's `off` reason, or "unavailable" when the read failed. */
  readonly off: { readonly reason: string; readonly detail?: string } | null;
  readonly refresh: () => Promise<void>;
  readonly diff: (turnId: string, path?: string) => Promise<DiffAnswer>;
  /** Put the files of a turn back (and of every later turn with `after`). A refusal is a message, not a throw. */
  readonly undo: (turnId: string, after: boolean) => Promise<UndoAnswer>;
};

const NONE: readonly TurnChanges[] = [];

export function useTurnChanges(sessionId: string | null, options: { readonly watch?: boolean } = {}): TurnChangesView {
  const client = useClient();
  const queries = useQueryClient();
  const id = sessionId ?? "";
  const query = useQuery({
    queryKey: keys.sessions.turnChanges(id),
    queryFn: () => client.sessions.turnChanges.list({ sessionId: id }),
    enabled: sessionId !== null && sessionId !== "",
    retry: false,
  });
  // the branch view (`useBranchChanges`) reads again with the turns: one feed, two keys
  const refresh = useCallback(async () => {
    await Promise.all([queries.invalidateQueries({ queryKey: keys.sessions.turnChanges(id) }), queries.invalidateQueries({ queryKey: keys.sessions.branchChanges(id) })]);
  }, [queries, id]);
  useEffect(() => (options.watch === true && id !== "" ? acquireSessionFeed(client, id, () => void refresh()) : undefined), [client, id, options.watch, refresh]);
  const diff = useCallback((turnId: string, path?: string) => client.sessions.turnChanges.diff({ sessionId: id, turnId, ...(path === undefined ? {} : { path }) }), [client, id]);
  const undo = useCallback(
    async (turnId: string, after: boolean): Promise<UndoAnswer> => {
      try {
        const done = await client.sessions.turnChanges.undo({ sessionId: id, turnId, after });
        await refresh();
        return "off" in done ? { ok: false, message: "Nothing was undone: changes are not tracked here." } : { ok: true, files: done.undone.length };
      } catch (error) {
        // a refusal changed nothing; any other failure is shown as it is
        return { ok: false, message: conflictMessage(error) ?? (error instanceof Error ? error.message : "The undo failed.") };
      }
    },
    [client, id, refresh],
  );
  const data = query.data;
  if (data === undefined) {
    return { state: query.isError ? "off" : "loading", turns: NONE, off: query.isError ? { reason: "unavailable" } : null, refresh, diff, undo };
  }
  if ("off" in data) {
    return { state: "off", turns: NONE, off: { reason: data.off, ...(data.detail === undefined ? {} : { detail: data.detail }) }, refresh, diff, undo };
  }
  return { state: "ready", turns: [...data.turns].reverse(), off: null, refresh, diff, undo };
}
