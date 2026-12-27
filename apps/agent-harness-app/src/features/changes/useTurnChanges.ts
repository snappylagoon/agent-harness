import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";

import type { MethodResult } from "@agent-harness/client-sdk";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { conflictMessage } from "./Changes";
import type { TurnChanges } from "./Changes";


export type ChangesState = "loading" | "off" | "ready";
export type DiffAnswer = MethodResult<"sessions.turn_changes.diff">;
export type UndoAnswer = { readonly ok: true; readonly files: number } | { readonly ok: false; readonly message: string };

export type TurnChangesView = {
  readonly state: ChangesState;
  readonly turns: readonly TurnChanges[];
  readonly off: { readonly reason: string; readonly detail?: string } | null;
  readonly refresh: () => Promise<void>;
  readonly diff: (turnId: string, path?: string) => Promise<DiffAnswer>;
  readonly undo: (turnId: string, after: boolean) => Promise<UndoAnswer>;
};

const NONE: readonly TurnChanges[] = [];

export function useTurnChanges(sessionId: string | null): TurnChangesView {
  const client = useClient();
  const queries = useQueryClient();
  const id = sessionId ?? "";
  const query = useQuery({
    queryKey: keys.sessions.turnChanges(id),
    queryFn: ({ signal }) => client.sessions.turnChanges.list({ sessionId: id }, { signal }),
    enabled: sessionId !== null && sessionId !== "",
    retry: false,
  });
  const refresh = useCallback(async () => {
    await Promise.all([queries.invalidateQueries({ queryKey: keys.sessions.turnChanges(id) }), queries.invalidateQueries({ queryKey: keys.sessions.branchChanges(id) })]);
  }, [queries, id]);
  const diff = useCallback((turnId: string, path?: string) => client.sessions.turnChanges.diff({ sessionId: id, turnId, ...(path === undefined ? {} : { path }) }), [client, id]);
  const undo = useCallback(
    async (turnId: string, after: boolean): Promise<UndoAnswer> => {
      try {
        const done = await client.sessions.turnChanges.undo({ sessionId: id, turnId, after });
        await refresh();
        return "off" in done ? { ok: false, message: "Nothing was undone: changes are not tracked here." } : { ok: true, files: done.undone.length };
      } catch (error) {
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
