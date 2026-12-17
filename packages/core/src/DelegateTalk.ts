/**
 * The names of the three tools a lead and its delegates talk with (docs/specs/SUBAGENT_UX_PLAN.md, S8), spelled once. The tools are
 * built in `packages/sessions/src/DelegateTalkTools.ts` and mounted by `packages/plugin-tools/src/DelegateTalk.ts`.
 */

/** The lead writes to one of its own delegates, by job id or child session id. */
export const SEND_MESSAGE = "agent_message";
/** The lead reads a delegate's latest result, optionally waiting for it. */
export const DELEGATE_OUTPUT = "agent_output";
/** A delegate asks its lead a question. */
export const ASK_PARENT = "agent_ask_parent";

export const DELEGATE_TALK_TOOL_NAMES = [SEND_MESSAGE, DELEGATE_OUTPUT, ASK_PARENT] as const;

/** The longest `agent_output` waits, in seconds. */
export const DELEGATE_OUTPUT_MAX_WAIT_SECONDS = 600;
