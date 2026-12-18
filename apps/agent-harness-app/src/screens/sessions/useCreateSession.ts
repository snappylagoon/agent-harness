import { useQueryClient } from "@tanstack/react-query";

import { useClient } from "../../client/ClientProvider";
import { notifyError } from "../../lib/Toast";
import { keys } from "../../client/Query";
import { useSidebarProject } from "../../features/sidebar/CurrentProject";
import { PermissionChoice, configOf, loadPermissionChoice } from "../../features/chat/PermissionMode";
import { recordModel } from "../../features/chat/SessionModel";
import { labelsForModel } from "../../features/chat/Settings";

// Creating a session, in one place for the new-session dialog and the new-session landing: an optional agent reference (empty: the host's
// default agent), an optional title, and the model and reasoning level as session labels (`labelsForModel`; with none chosen, the model the settings resolve: `recordModel`). The permission choice the person made last
// (`PermissionMode.ts`) is written into the new session's settings. The sessions lists are marked stale, not waited for.

export type NewSession = { readonly agent?: string; /** A catalogue agent to bind the new session to (`agents.list`); refused, no session is made. */ readonly catalogAgent?: string | null; readonly title?: string; readonly model?: string; readonly reasoning?: string; /** A subscription harness (`harnesses.status` id); "" or left out: the session type's own. Written as the session layer key `harness`. */ readonly harness?: string; /** A project (its id) the session works in; left out, the sidebar's current project (none: a chat with no project). */ readonly project?: string; /** A task folder of that project (its name); sent only together with a project. */ readonly workspace?: string | null; /** Reuse only when retrying the same creation attempt. */ readonly idempotencyKey?: string; /** The id the session takes, made by the client (the optimistic first message): then the call only creates, and the caller records the model and the caches. */ readonly sessionId?: string };

export function useCreateSession() {
  const client = useClient();
  const queries = useQueryClient();
  const currentProject = useSidebarProject();
  return async ({ agent = "", catalogAgent = null, title = "", model = "", reasoning = "", harness = "", project = currentProject ?? undefined, workspace = null, idempotencyKey, sessionId }: NewSession = {}) => {
    const created = await client.sessions.create({
      ...(project === undefined ? {} : { project }),
      ...(project === undefined || workspace === null ? {} : { workspace }),
      ...(catalogAgent === null ? {} : { agent: catalogAgent }),
      ...(agent.trim() === "" ? {} : { agentRef: agent.trim() }),
      ...(title.trim() === "" ? {} : { title: title.trim() }),
      ...(sessionId === undefined ? {} : { sessionId }),
      labels: labelsForModel(model, reasoning),
    }, idempotencyKey === undefined ? undefined : { idempotencyKey });
    // the permission choice the person made last goes with them into the new session (`ask` is what a session has without one)
    const choice = loadPermissionChoice();
    if (choice !== PermissionChoice.Ask) {
      await client.sessions.settings.update({ sessionId: created.session.id, config: configOf(choice) as never }).catch((error: unknown) => void notifyError(error));
    }
    // the harness chosen in the composer is the session layer's `harness` key (the same key as the Session settings field)
    if (harness !== "") {
      await client.sessions.settings.update({ sessionId: created.session.id, config: { harness } as never }).catch((error: unknown) => void notifyError(error));
    }
    if (sessionId !== undefined) {
      // the optimistic first message: the real row replaces the optimistic one, the sidebar is not read again, and the model is recorded after the turn started
      queries.setQueryData(keys.sessions.get(created.session.id), { session: created.session, head: null, turnCount: 0 });
      queries.setQueryData<readonly { readonly id: string }[]>(keys.sessions.list({ project: project ?? "" }), (rows) => rows?.map((row) => row.id === created.session.id ? created.session : row));
      return created;
    }
    // a session made with no model choice still records the model it runs on, so its row and the other lists can name it (`SessionModel.ts`)
    await recordModel(client, created.session).catch((error: unknown) => void notifyError(error));
    void queries.invalidateQueries({ queryKey: keys.sessions.lists });
    return created;
  };
}
