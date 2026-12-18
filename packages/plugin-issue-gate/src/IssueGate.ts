import { HookDecisionKind } from "@agent-harness/agent";
import { ISSUE_WRITE, IssueState } from "@agent-harness/core";
import { PluginCapability, definePlugin, registerDelegateOptions, registerHook } from "@agent-harness/kernel";
import type { IHookLookups } from "@agent-harness/kernel";

// The issue-first guard (docs/ISSUES.md) as a bundled plugin: a delegation of a project chat may leave `issue` out; one that gives it
// needs the number of an issue that exists in the chat's project and is not closed. A chat with no project, and a run with no session,
// delegate freely. Any error of a lookup blocks (fail closed). The plugin also owns the `issue` and `task_folder` arguments of the catalog
// delegate tools: in a project chat both are optional, with no project neither is offered (a host without this plugin offers neither).

/** The local id of the hook; the registry id is `plugin:<row>:issue_before_delegation`. */
export const ISSUE_GATE_HOOK_ID = "issue_before_delegation";
/** The local id of the delegate options entry; the registry id is `plugin:<row>:issue_delegate_options`. */
export const ISSUE_GATE_DELEGATE_OPTIONS_ID = "issue_delegate_options";
/** The catalog delegate tools: `agent_<id>` (the host's CATALOG_DELEGATE_PREFIX, a test keeps both equal). */
export const ISSUE_GATE_MATCHER = "agent_*";

const ISSUE_FIRST = `create the issue with ${ISSUE_WRITE} (op create), then delegate with its number as \`issue\``;
type Block = { readonly decision: typeof HookDecisionKind.Block; readonly reason: string };
const block = (reason: string): Block => ({ decision: HookDecisionKind.Block, reason });

/** The block, or null to allow. Same rules and texts as the host's former core guard. */
export async function issueGateDecision(input: {
  readonly toolInput: unknown;
  readonly sessionId: string | null;
  readonly lookups: IHookLookups;
}): Promise<Block | null> {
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
  inject: ["hooks", "delegates"],
  capabilities: [PluginCapability.HooksGate, PluginCapability.DelegateOptions],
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
    registerDelegateOptions(ctx, {
      id: ISSUE_GATE_DELEGATE_OPTIONS_ID,
      options: (scope) => (scope.projectId === null ? {} : { issue: "optional", taskFolder: "optional" }),
    });
  },
});
