
import { AiDelegateRefused } from "@agent-harness/agent";
import { AiErrorCode, type AiCaller } from "@agent-harness/core";
import { SessionError } from "../Errors";

export interface ITaskFolderMaker {
  create(caller: AiCaller, projectId: string, name: string, parentSessionId: string): Promise<unknown>;
}

export async function makeAssignmentTaskFolder(
  maker: ITaskFolderMaker | null | undefined,
  caller: AiCaller,
  bound: { readonly projectId: string } | null,
  name: string,
  parentSessionId: string,
): Promise<void> {
  if (bound === null) {
    throw new AiDelegateRefused(AiErrorCode.InvalidInput, "task_folder needs a chat of a project");
  }
  if (maker === null || maker === undefined) {
    throw new AiDelegateRefused(AiErrorCode.Failed, "this host cannot make task folders for a sub-agent");
  }
  try {
    await maker.create(caller, bound.projectId, name, parentSessionId);
  } catch (error) {
    if (error instanceof SessionError) {
      throw new AiDelegateRefused(error.code, error.message);
    }
    throw new AiDelegateRefused(AiErrorCode.Failed, error instanceof Error ? error.message : String(error));
  }
}

export { makeAssignmentTaskFolder as makeDelegateTaskFolder };
