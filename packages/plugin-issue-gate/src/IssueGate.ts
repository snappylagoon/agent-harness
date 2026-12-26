import { HookDecisionKind } from "@agent-harness/agent";
import { ISSUE_WRITE, IssueState } from "@agent-harness/core";
import { PluginCapability, definePlugin, registerAssignmentOptions, registerHook } from "@agent-harness/kernel";
import type { IHookLookups } from "@agent-harness/kernel";


export const ISSUE_GATE_HOOK_ID = "issue_before_delegation";
export const ISSUE_GATE_ASSIGNMENT_OPTIONS_ID = "issue_delegate_options";
export const ISSUE_GATE_DELEGATE_OPTIONS_ID = ISSUE_GATE_ASSIGNMENT_OPTIONS_ID;
export const ISSUE_GATE_MATCHER = "agent_*";

const ISSUE_FIRST = `create the issue with ${ISSUE_WRITE} (op create), then delegate with its number as \`issue\``;
type Block = { readonly decision: typeof HookDecisionKind.Block; readonly reason: string };
const block = (reason: string): Block => ({ decision: HookDecisionKind.Block, reason });

type GateRequest = {
  readonly toolInput: unknown;
  readonly sessionId: string | null;
  readonly lookups: IHookLookups;
};

export async function issueGateDecision(input: GateRequest): Promise<Block | null> {
  const entries = (input.toolInput as { agents?: unknown } | null | undefined)?.agents;
  for (const toolInput of Array.isArray(entries) ? entries : [input.toolInput]) {
    const blocked = await entryDecision({ ...input, toolInput });
    if (blocked !== null) return blocked;
  }
  return null;
}

async function entryDecision(input: GateRequest): Promise<Block | null> {
  if (input.sessionId === null) {
    return null;
  }
  const given = (input.toolInput as { issue?: unknown } | null | undefined)?.issue;
  if (given === undefined || given === null) {
    return null;
  }
  try {
    const session = await input.lookups.getSession();
    if (session?.projectId === undefined) {
      return null;
    }
    const number = typeof given === "number" && Number.isInteger(given) && given >= 1 ? given : 0;
    if (number === 0) {
      return block(`a delegation needs the number of its issue as \`issue\`: ${ISSUE_FIRST}`);
    }
    const issue = await input.lookups.getIssue(number);
    if (issue === null) {
      return block(`there is no issue #${number} in this project: ${ISSUE_FIRST}`);
    }
    return issue.status === IssueState.Closed ? block(`issue #${number} is closed: reopen it, or ${ISSUE_FIRST}`) : null;
  } catch (error) {
    return block(`the issue could not be checked (${error instanceof Error ? error.message : String(error)}): ${ISSUE_FIRST}`);
  }
}

export default definePlugin({
  name: "issue-gate",
  inject: ["hooks", "assignableAgents"],
  capabilities: [PluginCapability.HooksGate, PluginCapability.AssignmentOptions],
  apply(ctx) {
    registerHook(ctx, {
      id: ISSUE_GATE_HOOK_ID,
      event: "pre_tool_use",
      kind: "gate",
      matcher: ISSUE_GATE_MATCHER,
      handler: async (payload, call) => {
        const p = payload as { tool_input?: unknown; session_id?: string | null };
        return (await issueGateDecision({ toolInput: p.tool_input, sessionId: p.session_id ?? null, lookups: call.lookups })) ?? undefined;
      },
    });
    registerAssignmentOptions(ctx, {
      id: ISSUE_GATE_DELEGATE_OPTIONS_ID,
      options: (scope) => (scope.projectId === null ? {} : { issue: "optional", taskFolder: "optional" }),
    });
  },
});
