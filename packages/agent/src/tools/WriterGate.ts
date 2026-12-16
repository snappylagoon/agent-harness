import { AiErrorCode } from "@agent-harness/core";

import { AiToolErrorKind } from "./Contract";
import { AiToolFailure } from "./Local";
import type { AiToolContext } from "./Local";
import { classifyCommand } from "./ShellRisk";
import { toolCallContext } from "./Workspaces";
import type { ToolCallContext } from "./Workspaces";

/**
 * One writer per task folder: the host says, per call, which other session is the writer of the call's task folder
 * (`writeRefusal`: the writer's session id, or null when this session may write). A write tool asks the gate first.
 * Reads are never gated.
 */
export type WriteRefusal = (call: ToolCallContext) => string | null;

/** A check run at the start of a write tool; it throws `task_folder_writer_busy` when another session is the writer. */
export type WriteGate = (context: AiToolContext) => void;

/** Throws `task_folder_writer_busy` naming the writer session when `writerId` is not null. */
export function refuseWrite(writerId: string | null): void {
  if (writerId === null) {
    return;
  }
  throw new AiToolFailure(
    AiToolErrorKind.Denied,
    AiErrorCode.TaskFolderWriterBusy,
    `Session ${writerId} is the writer of this task folder, so this session cannot write here. Reads stay allowed.`,
  );
}

/** A bash command writes unless it is classified read-only. */
export function bashWrites(command: string): boolean {
  return classifyCommand(command).risk !== "safe";
}

/** The gate of a `writeRefusal` hook; without a hook, a gate that lets every call through. */
export function writeGateOf(refusal: WriteRefusal | undefined): WriteGate {
  return (context) => {
    if (refusal !== undefined) {
      refuseWrite(refusal(toolCallContext(context.conversationId, context.caller)));
    }
  };
}
