import { useQuery } from "@tanstack/react-query";
import type { AgentClient, MethodResult } from "@agent-harness/client-sdk";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";

import { MODEL_PATH, getIn } from "../settings/TypeSettings";
import { MODEL_LABEL } from "./Settings";


type Settings = MethodResult<"sessions.settings.get">["settings"];

export function effectiveModelOf(settings: Pick<Settings, "effective">): string {
  return String(getIn(settings.effective as never, MODEL_PATH) ?? "");
}

export async function recordModel(client: AgentClient, session: { readonly id: string; readonly labels: Readonly<Record<string, string>> }): Promise<Readonly<Record<string, string>>> {
  if ((session.labels[MODEL_LABEL] ?? "") !== "") {
    return session.labels;
  }
  const model = effectiveModelOf((await client.sessions.settings.get({ sessionId: session.id })).settings);
  if (model === "") {
    return session.labels;
  }
  const labels = { ...session.labels, [MODEL_LABEL]: model };
  await client.sessions.update({ sessionId: session.id, labels });
  return labels;
}

export function useRowModel(row: { readonly id: string; readonly labels: Readonly<Record<string, string>> }): string | null {
  const client = useClient();
  const labelled = row.labels[MODEL_LABEL] ?? "";
  const settings = useQuery({ queryKey: keys.rowModel(row.id), enabled: labelled === "", queryFn: () => client.sessions.settings.get({ sessionId: row.id }), retry: false, staleTime: ROW_STALE_MS });
  if (labelled !== "") {
    return labelled;
  }
  const resolved = settings.data === undefined ? "" : effectiveModelOf(settings.data.settings);
  return resolved === "" ? null : resolved;
}

const ROW_STALE_MS = 5 * 60_000;
