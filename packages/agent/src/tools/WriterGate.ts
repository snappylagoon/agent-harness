import { AiErrorCode } from "@agent-harness/core";

import { AiToolErrorKind } from "./Contract";
import { AiToolFailure } from "./Local";
import type { AiToolContext } from "./Local";
import { classifyCommand } from "./ShellRisk";
import { toolCallContext } from "./Workspaces";
import type { ToolCallContext } from "./Workspaces";

export type WriteRefusal = (call: ToolCallContext) => string | null;

export type WriteGate = (context: AiToolContext) => void;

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

export function bashWrites(command: string): boolean {
  return classifyCommand(command).risk !== "safe";
}

export function writeGateOf(refusal: WriteRefusal | undefined): WriteGate {
  return (context) => {
    if (refusal !== undefined) {
      refuseWrite(refusal(toolCallContext(context.conversationId, context.caller)));
    }
  };
}
