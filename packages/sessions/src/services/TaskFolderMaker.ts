/**
 * The seam a delegate's `task_folder` uses: the host makes the task folder (its create path: keyed lock, rollback, the
 * `TaskFolderCreated` event, lineage with origin `orchestrator`) and the delegated child session is bound to it.
 */

import { AiDelegateRefused } from "@agent-harness/agent";
import { AiErrorCode, type AiCaller } from "@agent-harness/core";
import { SessionError } from "../Errors";

export interface ITaskFolderMaker {
  /** Make the task folder `name` in the project, as made by the lead session `parentSessionId`. Throws when it cannot be made. */
  create(caller: AiCaller, projectId: string, name: string, parentSessionId: string): Promise<unknown>;
}

/**
 * Make the folder a delegate asked for, before its child session exists. Any failure is an `AiDelegateRefused` with the
 * create error's code, so the tool fails typed and nothing of the sub-agent is made.
 */
export async function makeDelegateTaskFolder(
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
