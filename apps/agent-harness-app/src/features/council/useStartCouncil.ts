import { useQueryClient } from "@tanstack/react-query";
import { COUNCIL_SESSION_LABEL } from "./CouncilBindings";

import { useClient } from "../../client/ClientProvider";
import { seedSession } from "../../screens/sessions/OptimisticSend";
import { useCreateSession } from "../../screens/sessions/useCreateSession";
import type { NewSession } from "../../screens/sessions/useCreateSession";
import { useSidebarProject } from "../sidebar/CurrentProject";
import { councilRosterCommand } from "./Council";
import type { CouncilAsk } from "./Council";

/** One Council always runs in a new council session: create it, save the roster, send the question. Returns the new session id. */
export function useStartCouncil() {
  const client = useClient();
  const queries = useQueryClient();
  const createSession = useCreateSession();
  const project = useSidebarProject();
  return async (ask: CouncilAsk, options: Pick<NewSession, "model" | "reasoning" | "workspace" | "labels"> = {}): Promise<string> => {
    const { id } = ask;
    const { session } = await createSession({ ...options, labels: { ...options.labels, [COUNCIL_SESSION_LABEL]: "true" }, idempotencyKey: id, sessionId: id });
    seedSession(queries, session, project);
    const result = await client.commands.run(councilRosterCommand(session.id, ask.roster));
    if (result.kind !== "action" || !result.ok) throw new Error(result.kind === "action" ? result.message : "Unable to start Council.");
    await client.turns.start({ sessionId: session.id, message: ask.focus, references: [...ask.references], externalRef: id }, { idempotencyKey: id });
    return session.id;
  };
}
