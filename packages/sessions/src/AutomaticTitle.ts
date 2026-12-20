import { PROJECT_ORCHESTRATOR_TITLE } from "@agent-harness/core";
import { OperationDecidedBy, OperationTrigger } from "@agent-harness/core/operations/Run";
import { FIRST_SENTENCE } from "@agent-harness/core/operations/Title";
import type { Session } from "./records/Session";
import type { ISessionUnitOfWork } from "./repositories";

type TitleRecord = Pick<Session, "title" | "titleRunId">;

export function hasPlaceholderTitle(session: TitleRecord): boolean {
  return session.titleRunId === null && session.title === PROJECT_ORCHESTRATOR_TITLE;
}

// The saved title and its run are updated together. The run distinguishes the
// first-sentence fallback from a generated title or a person's rename.
export async function hasFinalTitle(uow: ISessionUnitOfWork, session: TitleRecord): Promise<boolean> {
  if (session.title === null || hasPlaceholderTitle(session)) return false;
  const run = session.titleRunId === null ? null : await uow.operationRuns.get(session.titleRunId);
  const result = run?.result as { readonly address?: unknown } | null | undefined;
  return run?.decidedBy !== OperationDecidedBy.Executor || run.trigger === OperationTrigger.Manual || result?.address !== FIRST_SENTENCE;
}
