import { useQueries } from "@tanstack/react-query";
import { useMemo } from "react";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import type { ToolView } from "../../feed/Reducer";
import { clippedIdsOf, foldedGroups, sectionEndOf, workOf } from "../../feed/TurnWork";
import type { TurnView } from "../../feed/TurnView";
import { useOpenGroups } from "./WorkDrawerState";

/** The protocol cap on the tool use ids of one `turns.tool_results` read. */
const BATCH = 200;

type Whole = { readonly toolUseId: string; readonly output: string; readonly isError: boolean };

/** A turn view with the whole results laid over its clipped tool views; the view has no clipped result left when all came. */
export function withWholeResults(view: TurnView, results: readonly Whole[]): TurnView {
  if (results.length === 0) return view;
  const whole = new Map(results.map((one) => [one.toolUseId, one] as const));
  const tools: Record<string, ToolView> = { ...view.tools };
  for (const [callId, tool] of Object.entries(view.tools)) {
    const found = whole.get(tool.toolUseId);
    if (found === undefined || tool.outputBytes === undefined) continue;
    const { outputBytes: _clipped, ...rest } = tool;
    tools[callId] = { ...rest, output: found.output, isError: found.isError };
  }
  return { ...view, tools, clipped: Object.values(tools).some((tool) => tool.outputBytes !== undefined) };
}

/**
 * A turn read lean has its long tool results clipped. When a work drawer opens, only the clipped results of that drawer
 * are read (`turns.tool_results`, in batches) and laid over the view; the other drawers of the turn stay clipped until
 * they open. A settled turn does not change, so each read is kept.
 */
export function useFullTurn(sessionId: string, view: TurnView): TurnView {
  const client = useClient();
  const open = useOpenGroups(view.turnId);
  const groups = useMemo(() => {
    const work = workOf(view);
    return foldedGroups(work).map((group) => ({ name: sectionEndOf(view, work, group.at + group.length), ids: clippedIdsOf(view, group) })).filter((one) => one.ids.length > 0);
  }, [view]);
  const reads = useQueries({
    queries: groups.map(({ name, ids }) => ({
      queryKey: keys.sessions.toolResults(sessionId, view.turnId, `${name}:${ids.length}:${ids[0]}`),
      enabled: open.has(name),
      staleTime: Number.POSITIVE_INFINITY,
      queryFn: async (): Promise<readonly Whole[]> => {
        const out: Whole[] = [];
        for (let from = 0; from < ids.length; from += BATCH) out.push(...(await client.turns.toolResults({ sessionId, turnId: view.turnId, toolUseIds: ids.slice(from, from + BATCH) })).items);
        return out;
      },
    })),
  });
  const data = reads.map((read) => read.data);
  return useMemo(() => withWholeResults(view, data.flatMap((one) => one ?? [])), [view, ...data]);
}
