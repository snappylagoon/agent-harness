import { useQuery } from "@tanstack/react-query";
import type { AgentClient, MethodResult } from "@agent-harness/client-sdk";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";

import { MODEL_PATH, getIn } from "../settings/TypeSettings";
import { MODEL_LABEL } from "./Settings";

// The model of a session, recorded in one place. The label `model` is the one record every reader uses (the sidebar row, the archived list, the CLI), and it is written
// by the app, not by the engine (labels are the client's data). Two cases write it: the person's choice (`ModelSelector`, `useCreateSession`), and a session made with
// no choice, which `recordModel` stamps with the model the session's own settings resolve, the one its first message runs on. Without that stamp the composer names a
// model (`resolvedModel`) while the session records none, and its row has no model line. A session that has none (made before the stamp) is named from the same
// settings when it is shown (`useRowModel`), with no migration.

type Settings = MethodResult<"sessions.settings.get">["settings"];

/** The model a session's settings resolve (`agent.generation.text.model` of the effective layer); "" when they name none. */
export function effectiveModelOf(settings: Pick<Settings, "effective">): string {
  return String(getIn(settings.effective as never, MODEL_PATH) ?? "");
}

/**
 * Stamp the label `model` on a session that has none, with the model its settings resolve. A session with a model keeps it; settings that name none leave it as it is.
 * Returns the labels the session has after it.
 */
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

/**
 * The model a list row names: its label when it has one, else the model the session's own settings resolve (its own cache entry, outside `["sessions"]`: a session event does not read it again for every row; one read per unlabelled row, and only while it has no label). Null until the settings are read, or when they name no model.
 */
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
