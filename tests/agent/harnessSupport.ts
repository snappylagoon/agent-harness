import { z } from "zod";

import { AiCancellation } from "@agent-harness/agent/engine/Step";
import type { IAiHarnessServices } from "@agent-harness/agent/harness/Services";
import { AiAnswerSchema } from "@agent-harness/core/ask/index";
import type { AiAnswer, AiApprovalAsk, AiQuestionAsk } from "@agent-harness/core/ask/index";
import type { AiCaller } from "@agent-harness/core/Caller";
import { ManualClock } from "@agent-harness/core/Clock";
import type { IAiGenerator } from "@agent-harness/core/Execution";
import { countingIds } from "@agent-harness/core/Ids";
import type { AiApprover } from "@agent-harness/agent/tools/Approval";
import { AiToolAccess, aiToolListEverything } from "@agent-harness/agent/tools/Contract";
import type { IAiToolRuntime } from "@agent-harness/agent/tools/Contract";
import { LocalRuntime } from "@agent-harness/agent/tools/Local";
import type { AiPermissionSettings } from "@agent-harness/agent/tools/Permissions";
import { resolveTools } from "@agent-harness/agent/tools/Toolset";
import type { AiToolSet } from "@agent-harness/agent/tools/Toolset";

export const USER: AiCaller = { id: "ana", name: null, kind: "user" };

/** A runtime with an `echo` read tool, a `note` write tool and a `count` of what ran. */
export function runtimeWithRuns(): { runtime: LocalRuntime; ran: string[] } {
  const ran: string[] = [];
  const runtime = new LocalRuntime();
  runtime.tool({
    name: "echo",
    description: "Echo the text.",
    input: z.object({ text: z.string() }),
    access: AiToolAccess.Read,
    run: ({ text }) => {
      ran.push(`echo:${text}`);
      return `echo: ${text}`;
    },
  });
  runtime.tool({
    name: "note",
    description: "Write a note.",
    input: z.object({ text: z.string() }),
    run: ({ text }) => {
      ran.push(`note:${text}`);
      return { saved: text };
    },
  });
  return { runtime, ran };
}

export type ServicesOptions = {
  readonly runtime?: IAiToolRuntime | null;
  readonly approver?: AiApprover | null;
  readonly caller?: AiCaller | null;
  readonly autoApprove?: AiToolAccess | null;
  readonly permissions?: AiPermissionSettings | null;
  readonly approvalTimeout?: number | null;
  readonly askTimeout?: number | null;
  readonly questions?: boolean;
};

/** What a harness may use of a turn, over `runtime`: its tools resolved as `start` resolves them. */
export async function servicesOf(
  options: ServicesOptions = {},
): Promise<IAiHarnessServices & { cancellation: AiCancellation; toolset: AiToolSet }> {
  const runtime = options.runtime ?? null;
  const approver = options.approver ?? null;
  const permissions = options.permissions ?? null;
  const toolset = await resolveTools(runtime, aiToolListEverything(), {
    canApprove: approver !== null,
    autoApprove: options.autoApprove ?? null,
    permissions,
    caller: options.caller ?? null,
    clientTools: options.questions === true ? [(await import("@agent-harness/agent/tools/Ask")).askUserQuestionSpec()] : [],
  });
  return {
    generator: {} as IAiGenerator,
    tools: runtime,
    toolset,
    approver,
    askTimeout: options.askTimeout ?? null,
    approvalTimeout: options.approvalTimeout ?? 5,
    ids: countingIds("id"),
    caller: options.caller ?? null,
    autoApprove: options.autoApprove ?? null,
    permissions,
    cancellation: new AiCancellation(),
    clock: new ManualClock(),
  };
}

/** An approver that says `yes` or no to every approval, and answers questions with `reply`. */
export function approverSaying(yes: boolean, seen: (AiApprovalAsk | AiQuestionAsk)[] = []): AiApprover {
  return async (ask): Promise<AiAnswer | boolean> => {
    seen.push(ask);
    if (ask.kind === "approval") {
      return yes;
    }
    return AiAnswerSchema.parse({
      askId: ask.id,
      by: "ana",
      at: new Date(Date.UTC(2026, 0, 1)),
      replies: ask.questions.map((question) => ({ questionId: question.id, chosen: [], custom: "blue" })),
    });
  };
}

