import { useQueryClient } from "@tanstack/react-query";

import { useClient } from "../../client/ClientProvider";
import { notifyError } from "../../lib/Toast";
import { keys } from "../../client/Query";
import { useSidebarProject } from "../../features/sidebar/CurrentProject";
import { pendingPermission, setPendingPermission } from "../../features/chat/PendingPermission";
import { configOf } from "../../features/chat/PermissionMode";
import { recordModel } from "../../features/chat/SessionModel";
import { labelsForModel } from "../../features/chat/Settings";


export type NewSession = { readonly agent?: string;  readonly catalogAgent?: string | null; readonly title?: string; readonly model?: string; readonly reasoning?: string;  readonly harness?: string;  readonly project?: string;  readonly workspace?: string | null;  readonly idempotencyKey?: string;  readonly sessionId?: string; readonly sessionType?: string; readonly labels?: Readonly<Record<string, string>> };

export function useCreateSession() {
  const client = useClient();
  const queries = useQueryClient();
  const currentProject = useSidebarProject();
  return async ({ agent = "", catalogAgent = null, title = "", model = "", reasoning = "", harness = "", project = currentProject ?? undefined, workspace = null, idempotencyKey, sessionId, sessionType, labels }: NewSession = {}) => {
    const created = await client.sessions.create({
      ...(project === undefined ? {} : { project }),
      ...(project === undefined || workspace === null ? {} : { workspace }),
      ...(catalogAgent === null ? {} : { agent: catalogAgent }),
      ...(agent.trim() === "" ? {} : { agentRef: agent.trim() }),
      ...(title.trim() === "" ? {} : { title: title.trim() }),
      ...(sessionId === undefined ? {} : { sessionId }),
      ...(sessionType === undefined ? {} : { sessionType }),
      labels: { ...labelsForModel(model, reasoning), ...labels },
    }, idempotencyKey === undefined ? undefined : { idempotencyKey });
    const choice = pendingPermission();
    setPendingPermission(null);
    if (choice !== null) {
      await client.sessions.settings.update({ sessionId: created.session.id, config: configOf(choice) as never }).catch((error: unknown) => void notifyError(error));
    }
    if (harness !== "") {
      await client.sessions.settings.update({ sessionId: created.session.id, config: { harness } as never }).catch((error: unknown) => void notifyError(error));
    }
    if (sessionId !== undefined) {
      queries.setQueryData(keys.sessions.get(created.session.id), { session: created.session, head: null, turnCount: 0 });
      queries.setQueryData<readonly { readonly id: string }[]>(keys.sessions.list({ project: project ?? "" }), (rows) => rows?.map((row) => row.id === created.session.id ? created.session : row));
      return created;
    }
    await recordModel(client, created.session).catch((error: unknown) => void notifyError(error));
    void queries.invalidateQueries({ queryKey: keys.sessions.lists });
    return created;
  };
}
